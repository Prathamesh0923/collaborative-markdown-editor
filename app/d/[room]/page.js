import { notFound } from 'next/navigation';
import Editor from '../../../components/Editor';
import { ROOM_PATTERN } from '../../../lib/protocol';

export default async function DocumentPage({ params }) {
  const { room } = await params;
  if (!ROOM_PATTERN.test(room)) notFound();
  return <Editor key={room} room={room} />;
}
