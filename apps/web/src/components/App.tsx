import { PageEvent } from '@ajit/protocol';
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { sendAnswer, sendInput } from '../api.ts';
import { applyEvent, emptyPage, type Entry, openPrompts, type Page, queuePlace } from '../log.ts';
import { createViewFrames, type ViewFrames } from '../views.ts';
import { Microphone } from '../voice/microphone.ts';
import { spokenAnswer } from '../voice/rules.ts';
import { JsonOutput, Line, Note, Prompt, View } from './Entries.tsx';

// The page: the log, the status line and the command line. Events from the
// server fold into the log; what the user types or says goes back as input or
// as an answer to the oldest open prompt.

/** `heard`: the words came from speech and haven't been sent or taken over by typing. */
type CommandLine = { text: string; heard: boolean };

const EMPTY_COMMAND: CommandLine = { text: '', heard: false };

export function App() {
  const [page, dispatch] = useReducer(applyEvent, emptyPage);
  const [command, setCommand] = useState<CommandLine>(EMPTY_COMMAND);
  const [voiceNote, setVoiceNote] = useState('');
  const [mic, setMic] = useState({ on: false, hearing: false });
  const frames = useMemo(createViewFrames, []);
  const input = useRef<HTMLInputElement>(null);
  const history = useRef({ lines: [] as string[], cursor: 0 });
  // Key and speech handlers live outside rendering; they read the latest state here.
  const latest = useRef({ page, command });
  latest.current = { page, command };

  const microphone = useMemo(
    () =>
      new Microphone({
        note: setVoiceNote,
        showHeard: (text) => setCommand({ text, heard: true }),
        keepHeard: () => setCommand((current) => ({ ...current, heard: false })),
        clearCommand: () => setCommand(EMPTY_COMMAND),
        commandText: () => latest.current.command.text,
        changed: setMic,
        deliver: (text) => void deliverSpoken(text, latest.current.page, report),
        report: (text) => report(text),
      }),
    [],
  );

  function report(text: string) {
    dispatch({ kind: 'line', who: 'system', text });
  }

  useEffect(() => {
    const events = new EventSource('/events');
    events.onmessage = (message) => {
      const parsed = PageEvent.safeParse(JSON.parse(message.data));
      if (!parsed.success) {
        console.warn('An event this page does not understand:', parsed.error);
        return;
      }
      const event = parsed.data;
      if (event.kind === 'view-value' || event.kind === 'view-status') {
        frames.deliver(event);
      }
      dispatch(event);
      if (event.kind === 'prompt-done') {
        input.current?.focus();
      }
    };
    return () => events.close();
  }, [frames]);

  useEffect(() => {
    // Ctrl+Space turns listening on and off. During an utterance any other key
    // holds it for editing; Escape drops it.
    const onVoiceKey = (k: KeyboardEvent) => {
      if (k.ctrlKey && k.code === 'Space') {
        k.preventDefault();
        k.stopImmediatePropagation();
        microphone.toggle();
        return;
      }
      if (!microphone.on) {
        return;
      }
      if (k.key === 'Escape' && microphone.active) {
        microphone.release();
        setCommand(EMPTY_COMMAND);
        return;
      }
      if (k.key !== 'Enter') {
        microphone.hold();
      }
    };
    // A digit answers the oldest open prompt while the command line is empty.
    const onDigit = (k: KeyboardEvent) => {
      if (!/^[1-9]$/.test(k.key) || latest.current.command.text) {
        return;
      }
      const focused = document.activeElement;
      if (focused?.tagName === 'INPUT' && focused !== input.current) {
        return;
      }
      const oldest = openPrompts(latest.current.page)[0];
      const option = oldest?.prompt.options[Number(k.key) - 1];
      if (oldest && option) {
        k.preventDefault();
        void sendAnswer({ id: oldest.prompt.id, answer: option.id });
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      if (!(e.target instanceof Element && e.target.closest('#mic'))) {
        microphone.hold();
      }
    };
    document.addEventListener('keydown', onVoiceKey, true);
    document.addEventListener('keydown', onDigit);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('keydown', onVoiceKey, true);
      document.removeEventListener('keydown', onDigit);
      document.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [microphone]);

  const onCommandKey = (k: ReactKeyboardEvent<HTMLInputElement>) => {
    const past = history.current;
    if (k.key === 'Enter') {
      const line = command.text;
      setCommand(EMPTY_COMMAND);
      if (!line.trim()) {
        return;
      }
      past.lines.push(line);
      past.cursor = past.lines.length;
      microphone.release();
      if (line.trim() === 'clear') {
        dispatch({ kind: 'clear' });
        return;
      }
      void sendInput({ line });
    } else if (k.key === 'ArrowUp' && past.cursor > 0) {
      k.preventDefault();
      past.cursor--;
      setCommand({ text: past.lines[past.cursor]!, heard: false });
    } else if (k.key === 'ArrowDown') {
      past.cursor = Math.min(past.lines.length, past.cursor + 1);
      setCommand({ text: past.lines[past.cursor] ?? '', heard: false });
    }
  };

  const status = [voiceNote, ...page.busy.map((who) => `${who} is working…`)].filter(Boolean).join('   ');
  return (
    <>
      <Log onBackgroundClick={() => input.current?.focus()}>
        {page.entries.map((entry) => (
          <EntryView key={entry.key} entry={entry} page={page} frames={frames} />
        ))}
      </Log>
      <div id="status">{status}</div>
      <div id="bar">
        <label htmlFor="input">root#</label>
        <input
          id="input"
          ref={input}
          className={command.heard ? 'heard' : undefined}
          value={command.text}
          onInput={(e) => setCommand({ text: e.currentTarget.value, heard: false })}
          onKeyDown={onCommandKey}
          autoComplete="off"
          spellCheck={false}
          autoFocus
        />
        <span
          id="mic"
          className={[mic.on ? 'on' : '', mic.hearing ? 'hearing' : ''].filter(Boolean).join(' ')}
          title="Ctrl+Space turns listening on and off"
          onClick={() => microphone.toggle()}
        >
          {mic.on ? '● mic' : '○ mic'}
        </span>
      </div>
    </>
  );
}

function EntryView({ entry, page, frames }: { entry: Entry; page: Page; frames: ViewFrames }) {
  switch (entry.kind) {
    case 'line':
      return <Line entry={entry} />;
    case 'note':
      return <Note entry={entry} />;
    case 'json':
      return <JsonOutput entry={entry} />;
    case 'view':
      return <View entry={entry} frames={frames} />;
    case 'prompt':
      return (
        <Prompt
          entry={entry}
          place={queuePlace(page, entry.prompt.id)}
          onAnswer={(answer) => void sendAnswer({ id: entry.prompt.id, answer })}
        />
      );
  }
}

/** The log keeps to its bottom while the user hasn't scrolled up. */
function Log({ children, onBackgroundClick }: { children: ReactNode; onBackgroundClick: () => void }) {
  const log = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    if (atBottom.current && log.current) {
      log.current.scrollTop = log.current.scrollHeight;
    }
  });
  const onScroll = () => {
    const box = log.current!;
    atBottom.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
  };
  const onClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.target === log.current && !getSelection()?.toString()) {
      onBackgroundClick();
    }
  };
  return (
    <div id="log" ref={log} onScroll={onScroll} onClick={onClick}>
      {children}
    </div>
  );
}

/** A finished utterance: a short reply to the open prompt answers it; anything else is a message. */
async function deliverSpoken(text: string, page: Page, report: (text: string) => void): Promise<void> {
  const oldest = openPrompts(page)[0];
  const answer = oldest && spokenAnswer(text, oldest.prompt.options);
  if (!oldest || !answer) {
    await sendInput({ line: text, spoken: true });
    return;
  }
  const refusal = `🎙 "${text}" — this prompt needs a key or a click.`;
  if (!oldest.prompt.voice) {
    report(refusal);
    return;
  }
  const settled = await sendAnswer({ id: oldest.prompt.id, answer, spoken: true });
  if (!settled) {
    report(refusal);
  }
}
