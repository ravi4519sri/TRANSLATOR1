
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { Language, TranscriptEntry } from './types';
import { decode, decodeAudioData, createPcmBlob } from './utils/audio-utils';
import AudioVisualizer from './components/AudioVisualizer';

const App: React.FC = () => {
  const [isRecording, setIsRecording] = useState(false);
  const [targetLanguage, setTargetLanguage] = useState<Language>(Language.ENGLISH);
  const [history, setHistory] = useState<TranscriptEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);

  const [currentOriginal, setCurrentOriginal] = useState('');
  const [currentTranslated, setCurrentTranslated] = useState('');

  // Use refs for transcription to avoid stale closures in Live API callbacks as per guidelines
  const currentOriginalRef = useRef('');
  const currentTranslatedRef = useRef('');

  const sessionRef = useRef<any>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef(0);
  const audioSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());

  const stopSession = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current.close?.();
      sessionRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      inputAudioCtxRef.current.close();
      inputAudioCtxRef.current = null;
    }
    if (outputAudioCtxRef.current) {
      outputAudioCtxRef.current.close();
      outputAudioCtxRef.current = null;
    }
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
    }
    setIsRecording(false);
    nextStartTimeRef.current = 0;
    audioSourcesRef.current.forEach(s => s.stop());
    audioSourcesRef.current.clear();
  }, [stream]);

  const startSession = async () => {
    try {
      setError(null);
      const userStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      setStream(userStream);

      // Create a new GoogleGenAI instance right before making an API call for the latest context
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      inputAudioCtxRef.current = inputCtx;
      outputAudioCtxRef.current = outputCtx;

      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: `You are BEBABU, the premium AI translation engine. 
            RULES:
            1. Listen to audio and transcribe accurately.
            2. Translate to ${targetLanguage} immediately.
            3. Do not engage in conversation.
            4. Output transcription for both user and model.`,
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            const source = inputCtx.createMediaStreamSource(userStream);
            const scriptProcessor = inputCtx.createScriptProcessor(4096, 1, 1);
            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createPcmBlob(inputData);
              // Solely rely on sessionPromise resolves to send real-time input
              sessionPromise.then((session) => {
                session.sendRealtimeInput({ media: pcmBlob });
              });
            };
            source.connect(scriptProcessor);
            scriptProcessor.connect(inputCtx.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            // Handle transcriptions using refs to ensure latest values are available
            if (message.serverContent?.inputTranscription) {
              const text = message.serverContent.inputTranscription.text;
              currentOriginalRef.current += text;
              setCurrentOriginal(currentOriginalRef.current);
            }
            if (message.serverContent?.outputTranscription) {
              const text = message.serverContent.outputTranscription.text;
              currentTranslatedRef.current += text;
              setCurrentTranslated(currentTranslatedRef.current);
            }

            if (message.serverContent?.turnComplete) {
              // Copy ref values to local variables before clearing, as per guidelines
              const finalOriginal = currentOriginalRef.current;
              const finalTranslated = currentTranslatedRef.current;
              
              if (finalOriginal.trim() || finalTranslated.trim()) {
                setHistory(prev => [{
                  id: Date.now().toString(),
                  original: finalOriginal,
                  translated: finalTranslated,
                  timestamp: Date.now()
                }, ...prev]);
              }
              
              currentOriginalRef.current = '';
              currentTranslatedRef.current = '';
              setCurrentOriginal('');
              setCurrentTranslated('');
            }

            // Handle audio output using recommended manual decoding and scheduling
            const audioData = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audioData && outputAudioCtxRef.current) {
              const ctx = outputAudioCtxRef.current;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
              const buffer = await decodeAudioData(decode(audioData), ctx, 24000, 1);
              const source = ctx.createBufferSource();
              source.buffer = buffer;
              source.connect(ctx.destination);
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += buffer.duration;
              audioSourcesRef.current.add(source);
            }

            // Handle interruptions
            if (message.serverContent?.interrupted) {
              audioSourcesRef.current.forEach(s => s.stop());
              audioSourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }
          },
          onerror: (e) => {
            setError('Connection lost. Please try again.');
            stopSession();
          },
          onclose: () => stopSession()
        }
      });

      sessionRef.current = await sessionPromise;
      setIsRecording(true);
    } catch (err) {
      setError('Could not connect. Please check microphone permissions.');
      stopSession();
    }
  };

  const downloadHistory = () => {
    if (history.length === 0) return;

    const content = history.map(entry => {
      const time = new Date(entry.timestamp).toLocaleTimeString([], { hour12: false });
      return `[${time}]\nSOURCE: ${entry.original}\nTRANSLATION (${targetLanguage}): ${entry.translated}\n----------------------------\n`;
    }).join('\n');

    const blob = new Blob([`BEBABU TRANSLATION LOG\nGenerated: ${new Date().toLocaleString()}\nTarget Language: ${targetLanguage}\n\n${content}`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Bebabu_Log_${new Date().toISOString().split('T')[0]}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col h-screen max-w-5xl mx-auto p-4 md:p-10 space-y-8">
      <header className="flex items-center justify-between border-b border-[#FEC288]/10 pb-6">
        <div>
          <h1 className="text-5xl font-black tracking-tighter uppercase text-gradient">
            BEBABU
          </h1>
          <p className="text-[10px] font-bold tracking-[0.3em] text-[#FEC288] mt-1 opacity-70">Neural Voice Translation</p>
        </div>
        <div className="flex flex-col items-end">
          <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">Translate To</label>
          <select
            disabled={isRecording}
            value={targetLanguage}
            onChange={(e) => setTargetLanguage(e.target.value as Language)}
            className="bg-[#1e293b] border border-[#FEC288]/20 rounded-xl px-4 py-2 text-sm font-bold text-white focus:ring-2 focus:ring-[#FD8A6B] outline-none transition-all cursor-pointer hover:border-[#FD8A6B]/50"
          >
            {Object.values(Language).map(lang => (
              <option key={lang} value={lang}>{lang}</option>
            ))}
          </select>
        </div>
      </header>

      <main className="flex-grow flex flex-col space-y-6 overflow-hidden">
        {/* Control Center */}
        <section className="bg-[#1e293b]/40 p-8 rounded-[2.5rem] border border-[#FEC288]/10 shadow-2xl backdrop-blur-md space-y-6 warm-glow">
          <div className="flex flex-col md:flex-row items-center justify-between gap-6">
            <div className="flex items-center space-x-4">
              <div className="relative">
                <div className={`w-3 h-3 rounded-full ${isRecording ? 'animate-ping' : ''}`} style={{ backgroundColor: isRecording ? '#FBEF76' : '#475569' }} />
                <div className="absolute top-0 w-3 h-3 rounded-full" style={{ backgroundColor: isRecording ? '#FBEF76' : '#475569' }} />
              </div>
              <span className="font-bold text-xl tracking-tight" style={{ color: isRecording ? '#FBEF76' : '#94a3b8' }}>
                {isRecording ? 'Bebabu is listening...' : 'Ready to translate'}
              </span>
            </div>
            
            <button
              onClick={isRecording ? stopSession : startSession}
              style={{ background: isRecording ? '#FA5C5C' : 'linear-gradient(135deg, #FA5C5C, #FD8A6B)' }}
              className="w-full md:w-auto px-12 py-4 rounded-2xl font-black text-white uppercase tracking-widest shadow-lg hover:scale-[1.03] active:scale-95 transition-all duration-300"
            >
              {isRecording ? 'Stop Session' : 'Start Bebabu'}
            </button>
          </div>

          <AudioVisualizer isRecording={isRecording} stream={stream} />
          
          {error && (
            <div className="bg-[#FA5C5C]/10 border border-[#FA5C5C]/30 text-[#FA5C5C] p-4 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center gap-3">
              <div className="w-2 h-2 rounded-full bg-[#FA5C5C]" />
              {error}
            </div>
          )}
        </section>

        {/* Translation Feed */}
        <section className="flex-grow flex flex-col min-h-0 bg-[#1e293b]/20 rounded-[2.5rem] border border-[#FEC288]/5 overflow-hidden">
          <div className="bg-[#1e293b]/60 px-8 py-4 flex justify-between items-center border-b border-[#FEC288]/10">
            <h2 className="text-[10px] font-black text-[#FEC288] uppercase tracking-[0.4em]">Live Transcription Feed</h2>
            <div className="flex items-center space-x-6">
              <button 
                onClick={downloadHistory}
                disabled={history.length === 0}
                className="flex items-center space-x-2 text-[10px] font-black text-[#FEC288] hover:text-[#FD8A6B] disabled:opacity-30 transition-all uppercase tracking-widest"
              >
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="3" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                <span>Export Logs</span>
              </button>
              <button 
                onClick={() => {
                  if (confirm('Are you sure you want to clear the logs?')) {
                    setHistory([]);
                    currentOriginalRef.current = '';
                    currentTranslatedRef.current = '';
                    setCurrentOriginal('');
                    setCurrentTranslated('');
                  }
                }}
                className="text-[10px] font-black text-[#FA5C5C] hover:opacity-60 transition-opacity uppercase tracking-widest"
              >
                Clear Logs
              </button>
            </div>
          </div>
          
          <div className="flex-grow overflow-y-auto p-8 space-y-8 scroll-smooth">
            {/* Live Card */}
            {(currentOriginal || currentTranslated) && (
              <div className="relative p-6 rounded-3xl bg-[#FBEF76]/5 border-l-4 border-[#FBEF76] animate-pulse shadow-sm">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-1">
                    <span className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Input</span>
                    <p className="text-slate-300 text-md">{currentOriginal || "..."}</p>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[9px] font-black text-[#FBEF76] uppercase tracking-widest">Translation</span>
                    <p className="text-white text-2xl font-black leading-tight">{currentTranslated || "..."}</p>
                  </div>
                </div>
              </div>
            )}

            {history.length === 0 && !currentOriginal && !currentTranslated && (
              <div className="h-full flex flex-col items-center justify-center opacity-10 grayscale py-20">
                <div className="text-9xl font-black text-white select-none">B</div>
                <p className="font-bold tracking-[0.8em] text-sm mt-4">NO ACTIVITY</p>
              </div>
            )}

            {history.map((entry) => (
              <div key={entry.id} className="group p-6 rounded-3xl border border-[#FEC288]/5 bg-[#1e293b]/20 hover:border-[#FD8A6B]/30 transition-all duration-300">
                <div className="flex items-center mb-4 opacity-30 group-hover:opacity-100 transition-opacity">
                   <span className="text-[9px] font-black text-[#FEC288]">
                    {new Date(entry.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <div className="h-[1px] flex-grow mx-4 bg-[#FEC288]/10" />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  <div className="space-y-1">
                    <span className="text-[9px] font-black text-slate-500 uppercase">Source</span>
                    <p className="text-slate-400 text-sm leading-relaxed italic">{entry.original}</p>
                  </div>
                  <div className="space-y-1">
                    <span className="text-[9px] font-black text-[#FD8A6B] uppercase">{targetLanguage}</span>
                    <p className="text-white text-lg font-bold leading-snug">{entry.translated}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="flex justify-between items-center py-4 border-t border-[#FEC288]/5">
        <p className="text-[9px] font-black uppercase tracking-[0.4em] text-slate-600">
          &copy; {new Date().getFullYear()} BEBABU &bull; Neural Translation Engine
        </p>
        <p className="text-[9px] font-bold text-slate-700">STABLE_REL_2.5</p>
      </footer>
    </div>
  );
};

export default App;
