// One voice call to the Pipecat bot: mic in, bot audio out, transcript + metrics + tool events as React state.
import { useEffect, useRef, useState } from "react";
import { PipecatClient } from "@pipecat-ai/client-js";
import { SmallWebRTCTransport } from "@pipecat-ai/small-webrtc-transport";

const BARS = 36;

// Two short tones, no audio files. Connect = rising, hang up = falling.
function chime(up) {
  try {
    const ctx = new AudioContext();
    (up ? [660, 880] : [660, 440]).forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.08, ctx.currentTime + i * 0.14);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.13);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.14);
      o.stop(ctx.currentTime + i * 0.14 + 0.14);
    });
  } catch { /* sound is decoration */ }
}

export function useCall(onToolEvent) {
  const [status, setStatus] = useState("idle"); // idle | connecting | live
  const [lines, setLines] = useState([]); // {who: "bot"|"you", text}
  const [speaking, setSpeaking] = useState(null); // "bot" | "you" | null
  const [levels, setLevels] = useState(() => Array(BARS).fill(0));
  const [ttfb, setTtfb] = useState([]); // {service, ms}
  const [turns, setTurns] = useState([]); // voice-to-voice ms per reply
  const [startedAt, setStartedAt] = useState(null);
  const client = useRef(null), audio = useRef(null), level = useRef(0), userDone = useRef(null);
  const toolRef = useRef(onToolEvent);
  toolRef.current = onToolEvent;

  // Sample the loudest of mic/bot every 70ms into a rolling waveform.
  useEffect(() => {
    if (status !== "live") return;
    const t = setInterval(() => {
      setLevels((l) => [...l.slice(1), level.current]);
      level.current *= 0.4;
    }, 70);
    return () => clearInterval(t);
  }, [status]);

  const add = (who, text) => setLines((l) => {
    const last = l[l.length - 1];
    if (last?.who === who && last.text.endsWith(text)) return l; // RTVI can resend the same output
    // Bot text streams in sentence by sentence: glue it onto the same bubble.
    if (who === "bot" && last?.who === "bot" && !last.done) return [...l.slice(0, -1), { ...last, text: `${last.text} ${text}` }];
    return [...l, { who, text }];
  });

  async function start() {
    if (client.current) return;
    setStatus("connecting");
    setLines([]); setTtfb([]); setTurns([]);
    const pc = new PipecatClient({
      transport: new SmallWebRTCTransport(),
      enableMic: true,
      enableCam: false,
      callbacks: {
        onBotReady: () => { setStatus("live"); setStartedAt(Date.now()); chime(true); },
        onTrackStarted: (track, p) => {
          if (p?.local || track.kind !== "audio") return;
          audio.current.srcObject = new MediaStream([track]);
          audio.current.play().catch(() => {});
        },
        onUserTranscript: (d) => d.final && add("you", d.text),
        // onBotOutput covers everything spoken, including the fixed greeting that skips the LLM.
        onBotOutput: (d) => d.output_type !== "word" && add("bot", d.text),
        onUserStartedSpeaking: () => setSpeaking("you"),
        onUserStoppedSpeaking: () => { setSpeaking(null); userDone.current = performance.now(); },
        onBotStartedSpeaking: () => {
          setSpeaking("bot");
          if (userDone.current) setTurns((t) => [...t, Math.round(performance.now() - userDone.current)]);
          userDone.current = null;
        },
        onBotStoppedSpeaking: () => {
          setSpeaking(null);
          setLines((l) => l.map((x, i) => (i === l.length - 1 ? { ...x, done: true } : x)));
        },
        onLocalAudioLevel: (v) => { level.current = Math.max(level.current, v); },
        onRemoteAudioLevel: (v) => { level.current = Math.max(level.current, v); },
        onMetrics: (m) => {
          const fresh = (m.ttfb || []).filter((x) => x.value > 0).map((x) => ({ service: x.processor, ms: Math.round(x.value * 1000) }));
          if (fresh.length) setTtfb((t) => [...t, ...fresh].slice(-60));
        },
        onServerMessage: (data) => toolRef.current?.(data),
        onDisconnected: () => end(true),
      },
    });
    client.current = pc;
    try {
      await pc.connect({ webrtcRequestParams: { endpoint: `${import.meta.env.VITE_API_URL || ""}/api/offer` } });
    } catch (e) {
      console.error(e);
      end(true);
    }
  }

  function end(fromServer) {
    const pc = client.current;
    client.current = null;
    if (pc && !fromServer) pc.disconnect();
    setStatus((s) => { if (s === "live") chime(false); return "idle"; });
    setSpeaking(null);
    setLevels(Array(BARS).fill(0));
  }

  useEffect(() => () => client.current?.disconnect(), []);

  return { status, lines, speaking, levels, ttfb, turns, startedAt, start, end: () => end(false), audio };
}
