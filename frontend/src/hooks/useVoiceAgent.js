import { useCallback, useEffect, useRef, useState } from "react";

const MAX_SPOKEN_SENTENCES = 8;

/**
 * Clean markdown-formatted assistant replies for natural, concise TTS playback.
 */
export function cleanTextForSpeech(rawText = "") {
  let text = String(rawText || "");
  if (!text.trim()) return "";

  const hasTable = /^\s*\|.*\|.*$/m.test(text);

  // Strip markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  // Remove table rows from spoken output
  text = text
    .split(/\r?\n/)
    .filter((line) => !/^\s*\|/.test(line))
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const cleaned = line
        .replace(/^\s*[-•*]\s+/, "")
        .replace(/^\s*\d+\.\s+/, "")
        .replace(/[`*_#]+/g, "")
        .replace(/[⚠️]/g, "")
        .trim();
      if (!cleaned) return "";
      return /[.!?:]$/.test(cleaned) ? cleaned : `${cleaned}.`;
    })
    .filter(Boolean)
    .join(" ");

  if (!text && hasTable) {
    return "I have displayed the full schedule table on your screen.";
  }

  const sentences = text.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [text];
  const trimmed = sentences
    .slice(0, MAX_SPOKEN_SENTENCES)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(" ");

  if (hasTable && !trimmed.toLowerCase().includes("table")) {
    return `${trimmed} I have displayed the full table on your screen.`;
  }
  return trimmed;
}

function pickPreferredVoice(voices = []) {
  if (!voices.length) return null;
  const preferredNames = [
    "Google US English",
    "Microsoft Aria Online (Natural) - English (United States)",
    "Microsoft Aria",
  ];
  for (const name of preferredNames) {
    const match = voices.find((v) => v.name === name);
    if (match) return match;
  }
  return (
    voices.find((v) => v.lang?.toLowerCase() === "en-us") ||
    voices.find((v) => v.lang?.toLowerCase().startsWith("en")) ||
    voices[0]
  );
}

/**
 * Pure browser-native Voice Agent hook (Web Speech API STT + TTS).
 * Zero backend changes, zero API keys, with Chrome quirk mitigations.
 */
export default function useVoiceAgent({ onFinalTranscript } = {}) {
  const isSupported =
    typeof window !== "undefined" &&
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition) &&
    Boolean(window.speechSynthesis);

  const [voiceMode, setVoiceMode] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [voiceError, setVoiceError] = useState(null);

  const recognitionRef = useRef(null);
  const voicesRef = useRef([]);
  const onFinalRef = useRef(onFinalTranscript);
  const submittedRef = useRef(false);
  const speakSessionRef = useRef(0);
  const startingRef = useRef(false);
  const activeUtteranceRef = useRef(null);
  const speakTimerRef = useRef(null);

  // Keep latest callback without forcing recognition recreation
  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
  }, [onFinalTranscript]);

  // Cache voices reliably on Chrome (onvoiceschanged)
  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const loadVoices = () => {
      voicesRef.current = window.speechSynthesis.getVoices() || [];
    };
    loadVoices();
    window.speechSynthesis.onvoiceschanged = loadVoices;
    return () => {
      window.speechSynthesis.onvoiceschanged = null;
    };
  }, []);

  const clearVoiceError = useCallback(() => {
    setVoiceError(null);
  }, []);

  const stopSpeaking = useCallback(() => {
    speakSessionRef.current += 1;
    if (speakTimerRef.current) {
      clearTimeout(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    activeUtteranceRef.current = null;
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    setIsSpeaking(false);
  }, []);

  const stopListening = useCallback(() => {
    startingRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Ignore if already stopped
      }
      recognitionRef.current = null;
    }
    setIsListening(false);
    setInterimTranscript("");
  }, []);

  // Cleanup active speech/recognition on unmount
  useEffect(() => {
    return () => {
      stopSpeaking();
      stopListening();
    };
  }, [stopSpeaking, stopListening]);

  const speak = useCallback((rawText) => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const cleaned = cleanTextForSpeech(rawText);
    if (!cleaned) return;

    // Reset any stuck speech queue first
    if (speakTimerRef.current) {
      clearTimeout(speakTimerRef.current);
      speakTimerRef.current = null;
    }
    window.speechSynthesis.cancel();
    const sessionId = ++speakSessionRef.current;

    // Split into sentence chunks to avoid cut-offs on long replies
    const chunks = cleaned.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [cleaned];
    const preferredVoice = pickPreferredVoice(
      voicesRef.current.length ? voicesRef.current : window.speechSynthesis.getVoices()
    );

    setIsSpeaking(true);

    const speakChunk = (index) => {
      if (sessionId !== speakSessionRef.current) return;
      if (index >= chunks.length) {
        activeUtteranceRef.current = null;
        setIsSpeaking(false);
        return;
      }
      const chunkText = chunks[index].trim();
      if (!chunkText) {
        speakChunk(index + 1);
        return;
      }
      const utterance = new SpeechSynthesisUtterance(chunkText);
      utterance.lang = "en-US";
      utterance.rate = 1.02;
      if (preferredVoice) utterance.voice = preferredVoice;
      // Hold ref so browser GC cannot kill utterance mid-playback
      activeUtteranceRef.current = utterance;

      utterance.onend = () => {
        if (sessionId === speakSessionRef.current) {
          speakChunk(index + 1);
        }
      };
      utterance.onerror = () => {
        if (sessionId === speakSessionRef.current) {
          activeUtteranceRef.current = null;
          setIsSpeaking(false);
        }
      };

      window.speechSynthesis.resume();
      window.speechSynthesis.speak(utterance);
    };

    // Short delay after cancel() prevents Edge from swallowing the first utterance
    speakTimerRef.current = setTimeout(() => {
      speakTimerRef.current = null;
      speakChunk(0);
    }, 60);
  }, []);

  const startListening = useCallback(() => {
    if (!isSupported) {
      setVoiceError("Voice Mode requires Chrome or Edge.");
      return;
    }
    // Prevent rapid double-click from aborting an in-flight start
    if (startingRef.current || recognitionRef.current) {
      return;
    }

    // Barge-in only when TTS is actually active
    if (window.speechSynthesis?.speaking || window.speechSynthesis?.pending) {
      stopSpeaking();
    }
    setVoiceError(null);
    submittedRef.current = false;
    startingRef.current = true;

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new SpeechRecognition();
    recognition.lang = "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognitionRef.current = recognition;

    let finalBuffer = "";

    recognition.onstart = () => {
      if (recognitionRef.current !== recognition) return;
      console.info("[VoiceAgent] Listening started");
      startingRef.current = false;
      setIsListening(true);
      setInterimTranscript("");
    };

    recognition.onaudiostart = () => {
      console.info("[VoiceAgent] Audio capture started");
    };

    recognition.onspeechstart = () => {
      console.info("[VoiceAgent] Speech detected");
    };

    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      console.info("[VoiceAgent] Result event:", event.results);
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const transcript = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) {
          finalBuffer += `${transcript} `;
        } else {
          interim += transcript;
        }
      }
      const preview = `${finalBuffer}${interim}`.trim();
      setInterimTranscript(preview);

      const hasFinal = finalBuffer.trim().length > 0;
      if (hasFinal && !submittedRef.current) {
        submittedRef.current = true;
        const finalText = finalBuffer.trim();
        setInterimTranscript("");
        if (onFinalRef.current) {
          onFinalRef.current(finalText);
        }
      }
    };

    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      const code = event?.error;
      console.warn("[VoiceAgent] Error event:", code, event?.message);
      if (code === "not-allowed" || code === "service-not-allowed") {
        setVoiceError("Microphone permission denied. Click the lock/site-info icon in the address bar and allow Microphone.");
      } else if (code === "audio-capture") {
        setVoiceError("No microphone detected. Check your Windows sound input device.");
      } else if (code === "no-speech") {
        setVoiceError("No speech detected. Speak closer to your mic and try again.");
      } else if (code === "network") {
        setVoiceError("Speech recognition network error. Web Speech STT requires Google Chrome or Microsoft Edge.");
      } else if (code === "aborted") {
        setVoiceError("Microphone listening was aborted. Close any other tab using the mic and check Chrome/Windows microphone permissions.");
      } else if (code) {
        setVoiceError(`Voice recognition error: ${code}`);
      }
      startingRef.current = false;
      setIsListening(false);
      setInterimTranscript("");
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      console.info("[VoiceAgent] Listening ended");
      startingRef.current = false;
      recognitionRef.current = null;
      setIsListening(false);
      setInterimTranscript("");
    };

    try {
      recognition.start();
    } catch {
      startingRef.current = false;
      recognitionRef.current = null;
      setVoiceError("Unable to start microphone capture. Please try again.");
      setIsListening(false);
    }
  }, [isSupported, stopSpeaking, stopListening]);

  return {
    isSupported,
    voiceMode,
    setVoiceMode,
    isListening,
    isSpeaking,
    interimTranscript,
    voiceError,
    clearVoiceError,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  };
}
