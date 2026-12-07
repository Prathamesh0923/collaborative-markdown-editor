'use client';
import { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react';
import Link from 'next/link';
import MarkdownIt from 'markdown-it';
import { SyncClient } from '../lib/syncClient';
import CursorLayer from './CursorLayer';

// html:false escapes raw HTML, and markdown-it rejects javascript: links.
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

const COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#008080', '#9a6324', '#d63384'];
const pick = (list) => list[Math.floor(Math.random() * list.length)];

function loadUser() {
  try {
    const saved = JSON.parse(sessionStorage.getItem('md-user'));
    if (saved?.name) return saved;
  } catch {}
  return { name: `${pick(['Quick', 'Calm', 'Bright', 'Bold'])} ${pick(['Otter', 'Falcon', 'Panda', 'Fox'])}`, color: pick(COLORS) };
}

export default function Editor({ room }) {
  const textarea = useRef(null);
  const client = useRef(null);
  const composing = useRef(false);
  const selection = useRef(null); // selection as CRDT anchors, survives remote edits
  const [, setVersion] = useState(0);
  const [text, setText] = useState('');
  const [user, setUser] = useState(null);
  const [mode, setMode] = useState('split');
  const [scroll, setScroll] = useState({ top: 0, width: 0, height: 0 });

  const rememberSelection = () => {
    const ta = textarea.current;
    const sync = client.current;
    if (!ta || !sync || composing.current) return;
    const backward = ta.selectionDirection === 'backward';
    selection.current = {
      start: sync.doc.anchorAt(ta.selectionStart),
      end: sync.doc.anchorAt(ta.selectionEnd),
      direction: ta.selectionDirection,
    };
    sync.setCursor(ta.selectionStart, ta.selectionEnd, backward);
  };

  const measure = () => {
    const ta = textarea.current;
    if (ta) setScroll({ top: ta.scrollTop, width: ta.clientWidth, height: ta.clientHeight });
  };

  useEffect(() => {
    const me = loadUser();
    setUser(me);
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const sync = new SyncClient({
      url: `${protocol}://${location.host}/ws?room=${encodeURIComponent(room)}`,
      user: me,
      onChange: ({ local }) => {
        const ta = textarea.current;
        const value = sync.text;
        if (ta && !composing.current && ta.value !== value) {
          const top = ta.scrollTop;
          ta.value = value;
          const sel = selection.current;
          if (!local && sel) {
            ta.setSelectionRange(sync.doc.offsetOf(sel.start) ?? 0, sync.doc.offsetOf(sel.end) ?? 0, sel.direction);
          }
          ta.scrollTop = top;
        }
        setText(value);
        setVersion((v) => v + 1);
      },
    });
    client.current = sync;
    sync.connect();
    return () => sync.close();
  }, [room]);

  useEffect(() => {
    const ta = textarea.current;
    const observer = new ResizeObserver(measure);
    observer.observe(ta);
    // The browser's own undo would also revert collaborators' text.
    const intercept = (e) => {
      if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
        e.preventDefault();
        replay(e.inputType === 'historyUndo' ? 'undo' : 'redo');
      }
    };
    ta.addEventListener('beforeinput', intercept);
    // React's onSelect misses some caret moves (programmatic, mobile handles).
    const onSelection = () => document.activeElement === ta && rememberSelection();
    document.addEventListener('selectionchange', onSelection);
    return () => {
      observer.disconnect();
      document.removeEventListener('selectionchange', onSelection);
      ta.removeEventListener('beforeinput', intercept);
    };
  }, []);

  useEffect(measure, [text, mode]);

  function replay(kind) {
    const offset = client.current?.[kind]();
    if (offset != null) {
      textarea.current.setSelectionRange(offset, offset);
      rememberSelection();
    }
  }

  function commit() {
    const ta = textarea.current;
    client.current?.setText(ta.value, ta.selectionEnd);
    rememberSelection();
    measure();
  }

  function onKeyDown(e) {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === 'z' || key === 'y') {
      e.preventDefault();
      replay(key === 'y' || e.shiftKey ? 'redo' : 'undo');
    }
  }

  function rename(name) {
    const next = { ...user, name };
    setUser(next);
    client.current?.setUser(next);
    try {
      sessionStorage.setItem('md-user', JSON.stringify(next));
    } catch {}
  }

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${room}.md` });
    a.click();
    URL.revokeObjectURL(url);
  }

  const deferred = useDeferredValue(text);
  const html = useMemo(() => markdown.render(deferred), [deferred]);
  const sync = client.current;
  const peers = sync ? [...sync.peers.entries()] : [];
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;

  return (
    <div className="app">
      <header>
        <Link href="/">← Docs</Link>
        <strong>{room}</strong>
        <span className={`status ${sync?.status ?? 'offline'}`} role="status">{sync?.status ?? 'offline'}</span>
        <span className="peers">
          {user && (
            <input className="me" style={{ borderColor: user.color }} value={user.name} maxLength={32}
              onChange={(e) => rename(e.target.value)} aria-label="Your name" />
          )}
          {peers.map(([id, peer]) => (
            <span key={id} className="peer" style={{ background: peer.user.color }}>{peer.user.name}</span>
          ))}
        </span>
        <span className="actions">
          {['edit', 'split', 'preview'].map((m) => (
            <button key={m} className={mode === m ? 'active' : ''} onClick={() => setMode(m)}>{m}</button>
          ))}
          <button onClick={() => navigator.clipboard?.writeText(location.href)}>copy link</button>
          <button onClick={download}>download</button>
        </span>
      </header>
      {sync?.error && <div className="error" role="alert">{sync.error}</div>}
      <div className={`panes ${mode}`}>
        <section className="editor">
          <textarea
            ref={textarea}
            aria-label="Markdown source"
            placeholder="# Start writing…"
            spellCheck={false}
            onChange={() => !composing.current && commit()}
            onCompositionStart={() => {
              composing.current = true;
              client.current?.pause();
            }}
            onCompositionEnd={() => {
              composing.current = false;
              commit();
              client.current?.resume();
            }}
            onSelect={rememberSelection}
            onKeyDown={onKeyDown}
            onScroll={measure}
          />
          <CursorLayer text={text} cursors={sync?.remoteCursors() ?? []} scroll={scroll} />
        </section>
        <article className="preview" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
      <footer>{words} words · {text.length} characters · {peers.length + 1} online</footer>
    </div>
  );
}
