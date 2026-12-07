import './globals.css';

export const metadata = { title: 'Collaborative Markdown Editor' };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
