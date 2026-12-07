'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function Home() {
  const router = useRouter();
  const [name, setName] = useState('');
  const open = (event) => {
    event.preventDefault();
    const room = name.trim().replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 64) ||
      Math.random().toString(36).slice(2, 10);
    router.push(`/d/${room}`);
  };
  return (
    <main className="home">
      <h1>Collaborative Markdown Editor</h1>
      <p>Open a document, share its link, and write together.</p>
      <form onSubmit={open}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Document name (blank = random)" aria-label="Document name" />
        <button type="submit">Open</button>
      </form>
    </main>
  );
}
