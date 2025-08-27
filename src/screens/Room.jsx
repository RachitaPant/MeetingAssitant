import React, { useEffect, useCallback, useState } from "react";
import ReactPlayer from "react-player";
import peer from "../service/peer";
import { useSocket } from "../context/SocketProvider";

const RoomPage = () => {
  const socket = useSocket();
  const [remoteSocketId, setRemoteSocketId] = useState(null);
  const [myStream, setMyStream] = useState();
  const [remoteStream, setRemoteStream] = useState();
  const [myRecognizer, setMyRecognizer] = useState(null);
  const [remoteRecognizer, setRemoteRecognizer] = useState(null);
  const [myTranscript, setMyTranscript] = useState("");
  const [remoteTranscript, setRemoteTranscript] = useState("");
  const [finalTranscript, setFinalTranscript] = useState("");
  const [summary, setSummary] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  // Load Vosk model for both local and remote audio
  useEffect(() => {
    (async () => {
      if (!window.Vosk) {
        console.error("Vosk not loaded – check script inclusion.");
        return;
      }

      try {
        console.log("Loading Vosk model...");
        const model = await window.Vosk.createModel("model.tar.gz", {
          sync: false,
          fsSync: false,
          persistent: false,
        });

        // Recognizer for local audio
        const myRec = new model.KaldiRecognizer(16000);
        myRec.on("partialresult", (msg) =>
          console.log("My Partial:", msg.result.partial)
        );
        myRec.on("result", (msg) => {
          setMyTranscript((prev) => prev + " " + msg.result.text);
          setFinalTranscript((prev) => prev + ` [You]: ${msg.result.text}`);
        });
        setMyRecognizer(myRec);

        // Recognizer for remote audio
        const remoteRec = new model.KaldiRecognizer(16000);
        remoteRec.on("partialresult", (msg) =>
          console.log("Remote Partial:", msg.result.partial)
        );
        remoteRec.on("result", (msg) => {
          setRemoteTranscript((prev) => prev + " " + msg.result.text);
          setFinalTranscript((prev) => prev + ` [Remote]: ${msg.result.text}`);
        });
        setRemoteRecognizer(remoteRec);
      } catch (err) {
        console.error("Vosk failed to load:", err);
      }
    })();
  }, []);

  // Process local audio stream
  useEffect(() => {
    if (!myStream || !myRecognizer) return;
    const audioCtx = new AudioContext();
    const src = audioCtx.createMediaStreamSource(myStream);
    const proc = audioCtx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => {
      try {
        myRecognizer.acceptWaveform(e.inputBuffer);
      } catch (err) {
        console.error("My Vosk error:", err);
      }
    };
    src.connect(proc);
    proc.connect(audioCtx.destination);
    return () => {
      proc.disconnect();
      src.disconnect();
      audioCtx.close();
    };
  }, [myStream, myRecognizer]);

  // Process remote audio stream
  useEffect(() => {
    if (!remoteStream || !remoteRecognizer) return;
    const audioCtx = new AudioContext();
    const src = audioCtx.createMediaStreamSource(remoteStream);
    const proc = audioCtx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => {
      try {
        remoteRecognizer.acceptWaveform(e.inputBuffer);
      } catch (err) {
        console.error("Remote Vosk error:", err);
      }
    };
    src.connect(proc);
    proc.connect(audioCtx.destination);
    return () => {
      proc.disconnect();
      src.disconnect();
      audioCtx.close();
    };
  }, [remoteStream, remoteRecognizer]);

  // Analyze transcript for summary
  const analyzeTranscript = useCallback(async () => {
    setIsAnalyzing(true);
    try {
      const body = {
        messages: [
          {
            role: "system",
            content:
              "You are an assistant summarizing meeting transcripts.Keep it concise and clear in bullet points , give recommendations.",
          },
          {
            role: "user",
            content: finalTranscript,
          },
        ],
      };
      const res = await fetch(
        "https://serverless-groq-endpoint.vercel.app/api/server",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        }
      );

      const data = await res.json();
      const summary = data.choices?.[0]?.message?.content;
      if (summary) {
        console.log("Groq Summary:", summary);
        setSummary(summary);
      } else {
        console.error("Groq returned no summary", data);
      }
    } catch (err) {
      console.error("Error analyzing transcript:", err);
    } finally {
      setIsAnalyzing(false);
    }
  }, [finalTranscript]);

  const handleUserJoined = useCallback(({ email, id }) => {
    console.log(`Email ${email} joined room`);
    setRemoteSocketId(id);
  }, []);

  const handleCallUser = useCallback(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: true,
    });
    const offer = await peer.getOffer();
    socket.emit("user:call", { to: remoteSocketId, offer });
    setMyStream(stream);
  }, [remoteSocketId, socket]);

  const handleIncommingCall = useCallback(
    async ({ from, offer }) => {
      setRemoteSocketId(from);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: true,
      });
      setMyStream(stream);
      console.log(`Incoming Call`, from, offer);
      const ans = await peer.getAnswer(offer);
      socket.emit("call:accepted", { to: from, ans });
    },
    [socket]
  );

  const sendStreams = useCallback(() => {
    for (const track of myStream.getTracks()) {
      peer.peer.addTrack(track, myStream);
    }
  }, [myStream]);

  const handleCallAccepted = useCallback(
    ({ from, ans }) => {
      peer.setLocalDescription(ans);
      console.log("Call Accepted!");
      sendStreams();
    },
    [sendStreams]
  );

  const handleEndCall = useCallback(() => {
    // Stop all tracks in myStream
    if (myStream) {
      myStream.getTracks().forEach((track) => track.stop());
    }
    // Close peer connection
    if (peer.peer) {
      peer.peer.close();
      peer.peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
    }
    // Analyze transcript for summary
    if (finalTranscript) {
      analyzeTranscript();
    }
    // Reset states
    setMyStream(null);
    setRemoteStream(null);
    setRemoteSocketId(null);
    setMyTranscript("");
    setRemoteTranscript("");
    setFinalTranscript("");
    // Notify other user
    if (remoteSocketId) {
      socket.emit("call:ended", { to: remoteSocketId });
    }
  }, [myStream, remoteSocketId, socket, finalTranscript, analyzeTranscript]);

  const handleCallEnded = useCallback(() => {
    // Handle remote user ending the call
    if (myStream) {
      myStream.getTracks().forEach((track) => track.stop());
    }
    if (peer.peer) {
      peer.peer.close();
      peer.peer = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
    }
    // Analyze transcript for summary
    if (finalTranscript) {
      analyzeTranscript();
    }
    setMyStream(null);
    setRemoteStream(null);
    setRemoteSocketId(null);
    setMyTranscript("");
    setRemoteTranscript("");
    setFinalTranscript("");
  }, [myStream, finalTranscript, analyzeTranscript]);

  const handleNegoNeeded = useCallback(async () => {
    const offer = await peer.getOffer();
    socket.emit("peer:nego:needed", { offer, to: remoteSocketId });
  }, [remoteSocketId, socket]);

  useEffect(() => {
    peer.peer.addEventListener("negotiationneeded", handleNegoNeeded);
    return () => {
      peer.peer.removeEventListener("negotiationneeded", handleNegoNeeded);
    };
  }, [handleNegoNeeded]);

  const handleNegoNeedIncomming = useCallback(
    async ({ from, offer }) => {
      const ans = await peer.getAnswer(offer);
      socket.emit("peer:nego:done", { to: from, ans });
    },
    [socket]
  );

  const handleNegoNeedFinal = useCallback(async ({ ans }) => {
    await peer.setLocalDescription(ans);
  }, []);

  useEffect(() => {
    peer.peer.addEventListener("track", async (ev) => {
      const remoteStream = ev.streams;
      console.log("GOT TRACKS!!");
      setRemoteStream(remoteStream[0]);
    });
  }, []);

  useEffect(() => {
    socket.on("user:joined", handleUserJoined);
    socket.on("incomming:call", handleIncommingCall);
    socket.on("call:accepted", handleCallAccepted);
    socket.on("peer:nego:needed", handleNegoNeedIncomming);
    socket.on("peer:nego:final", handleNegoNeedFinal);
    socket.on("call:ended", handleCallEnded);

    return () => {
      socket.off("user:joined", handleUserJoined);
      socket.off("incomming:call", handleIncommingCall);
      socket.off("call:accepted", handleCallAccepted);
      socket.off("peer:nego:needed", handleNegoNeedIncomming);
      socket.off("peer:nego:final", handleNegoNeedFinal);
      socket.off("call:ended", handleCallEnded);
    };
  }, [
    socket,
    handleUserJoined,
    handleIncommingCall,
    handleCallAccepted,
    handleNegoNeedIncomming,
    handleNegoNeedFinal,
    handleCallEnded,
  ]);

  return (
    <div className="p-4">
      <h1 className="text-2xl font-bold">Room Page</h1>
      <p className="text-lg">Lets Talk</p>
      <h4 className="text-md">
        {remoteSocketId ? "Connected" : "No one in room"}
      </h4>
      <div className="space-x-2 my-2">
        {myStream && (
          <button
            onClick={sendStreams}
            className="bg-blue-500 text-white px-4 py-2 rounded"
          >
            Send Stream
          </button>
        )}
        {remoteSocketId && (
          <button
            onClick={handleCallUser}
            className="bg-green-500 text-white px-4 py-2 rounded"
          >
            CALL
          </button>
        )}
        {(myStream || remoteStream) && (
          <button
            onClick={handleEndCall}
            className="bg-red-500 text-white px-4 py-2 rounded"
          >
            End Call
          </button>
        )}
      </div>
      {myStream && (
        <>
          <h2 className="text-xl">My Stream</h2>
          <ReactPlayer
            playing
            muted
            height="100px"
            width="200px"
            url={myStream}
            className="my-2"
          />
        </>
      )}
      {remoteStream && (
        <>
          <h2 className="text-xl">Remote Stream</h2>
          <ReactPlayer
            playing
            muted={false}
            height="100px"
            width="200px"
            url={remoteStream}
            className="my-2"
          />
        </>
      )}
      {(myTranscript || remoteTranscript) && (
        <>
          <h3 className="text-lg">My Transcript:</h3>
          <p>{myTranscript}</p>
          <h3 className="text-lg">Remote Transcript:</h3>
          <p>{remoteTranscript}</p>
          <h3 className="text-lg">Full Conversation:</h3>
          <p>{finalTranscript}</p>
        </>
      )}
      {summary && (
        <>
          <h3 className="text-lg">Conversation Summary:</h3>
          <p>{summary}</p>
        </>
      )}
      {isAnalyzing && <p>Generating summary...</p>}
      {!myRecognizer && !remoteRecognizer && <p>Loading Vosk Model...</p>}
    </div>
  );
};

export default RoomPage;
