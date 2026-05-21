import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Data-AI-Copilot',
  description: 'AI 数据诊断与优化平台',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
