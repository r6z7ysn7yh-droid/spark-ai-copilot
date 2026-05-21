'use client';

import { useState, useRef, useEffect } from 'react';
import { Hexagon, Paperclip, Send, Trash2, Plus, Sparkles, BookOpen, CircleDollarSign, Copy, Check, TriangleAlert, GitBranch, X, FileText, ImageIcon } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter';
import { vscDarkPlus } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { useChatHistory, type GraphRefineMeta } from '@/hooks/useChatHistory';
import { SparkDiagnosisPanel } from '@/components/spark/SparkDiagnosisPanel';
import { buildSparkDiagnosisReport } from '@/lib/spark/diagnosis-engine';
import { extractApplicationId } from '@/lib/spark/app-id';
import type { DiagnosisReport } from '@/lib/spark/types';
const SPARK_METRICS_MARKER = '[系统自动化拦截到该任务的物理指标]';

function parseGraphRefineHeaders(response: Response): GraphRefineMeta | null {
  if (response.headers.get('X-Graph-Refined') !== 'true') return null;
  const activeTables =
    response.headers.get('X-Graph-Tables')?.split(',').filter(Boolean) ?? [];
  return {
    prunedBytes: Number(response.headers.get('X-Graph-Pruned-Bytes') ?? 0),
    fullBytes: Number(response.headers.get('X-Graph-Full-Bytes') ?? 0),
    tableCount: Number(response.headers.get('X-Graph-Table-Count') ?? activeTables.length),
    activeTables,
    savedPercent: Number(response.headers.get('X-Graph-Saved-Percent') ?? 0),
    usedFallback: response.headers.get('X-Graph-Fallback') === 'true',
  };
}

function GraphRefineBadge({ meta }: { meta: GraphRefineMeta }) {
  return (
    <div className="mb-2 flex flex-col gap-1">
      <div className="inline-flex flex-wrap items-center gap-1.5 self-start rounded-lg border border-violet-200/90 bg-gradient-to-r from-violet-50 to-indigo-50 px-2.5 py-1 text-[11px] text-violet-900 shadow-sm">
        <GitBranch className="h-3 w-3 shrink-0 text-violet-500" />
        <span className="font-semibold">知识图谱已炼化</span>
        <span className="text-violet-300">|</span>
        <span>召回 {meta.tableCount} 张表</span>
        <span className="text-violet-300">|</span>
        <span>{(meta.prunedBytes / 1024).toFixed(1)} KB 注入</span>
        {meta.savedPercent > 0 && (
          <>
            <span className="text-violet-300">|</span>
            <span className="font-medium text-emerald-700">压缩 {meta.savedPercent}%</span>
          </>
        )}
        {meta.usedFallback && (
          <span className="rounded bg-amber-100 px-1 py-0.5 text-[10px] font-medium text-amber-800">
            兜底模式
          </span>
        )}
      </div>
      {meta.activeTables.length > 0 && (
        <p className="max-w-full truncate text-[10px] leading-snug text-slate-500" title={meta.activeTables.join(', ')}>
          激活子图：{meta.activeTables.join(' · ')}
        </p>
      )}
    </div>
  );
}

const SKILLS = [
  {
    id: 'spark',
    name: '✨ Spark 倾斜诊断',
    description: 'AI 数据倾斜诊断',
    icon: Sparkles,
    bgColor: 'bg-blue-50',
    iconColor: 'text-blue-500',
  },
  {
    id: 'warehouse',
    name: '📚 数仓资产管家',
    description: '口径答疑与链路探查',
    icon: BookOpen,
    bgColor: 'bg-amber-50',
    iconColor: 'text-amber-500',
  },
  {
    id: 'cost',
    name: '💰 智能 SQL 降本评审',
    description: '计算资源与成本优化',
    icon: CircleDollarSign,
    bgColor: 'bg-indigo-50',
    iconColor: 'text-indigo-500',
  },
];

const DEFAULT_SKILL_ID = 'spark';

const FILE_INPUT_ACCEPT =
  '.txt,.json,.csv,text/plain,text/csv,application/json,image/png,image/jpeg,image/webp,image/gif';
const MAX_TEXT_ATTACHMENT_BYTES = 200 * 1024;
const MAX_IMAGE_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_ATTACHMENT_CHARS = 12000;

type PendingAttachment = {
  id: string;
  name: string;
  kind: 'text' | 'image';
  mimeType: string;
  textContent?: string;
  previewUrl?: string;
};

function truncateText(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  return `${content.slice(0, maxChars)}\n\n…（附件内容已截断，仅保留前 ${maxChars} 字符）`;
}

function parseSparkDiagnosisPayload(content: string): {
  report: DiagnosisReport | null;
  cleanContent: string;
} {
  if (!content.includes(SPARK_METRICS_MARKER)) {
    return { report: null, cleanContent: content };
  }

  const markerIdx = content.indexOf(SPARK_METRICS_MARKER);
  const before = content.slice(0, markerIdx).trim();
  const afterMarker = content.slice(markerIdx + SPARK_METRICS_MARKER.length).trim();
  const jsonStart = afterMarker.indexOf('{');
  if (jsonStart === -1) {
    return { report: null, cleanContent: content };
  }

  let depth = 0;
  let jsonEnd = -1;
  for (let i = jsonStart; i < afterMarker.length; i += 1) {
    const ch = afterMarker[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        jsonEnd = i + 1;
        break;
      }
    }
  }
  if (jsonEnd <= 0) {
    return { report: null, cleanContent: content };
  }

  try {
    const report = JSON.parse(afterMarker.slice(jsonStart, jsonEnd)) as DiagnosisReport;
    if (!report?.appId || !report?.stageMetrics) {
      return { report: null, cleanContent: content };
    }
    const tail = afterMarker.slice(jsonEnd).trim().replace(/^用户问题:\s*/i, '').trim();
    const cleanContent = [before, tail].filter(Boolean).join('\n\n').trim() || tail || before;
    return { report, cleanContent };
  } catch {
    return { report: null, cleanContent: content };
  }
}

function getUserMessageDisplayContent(content: string): string {
  const sparkParsed = parseSparkDiagnosisPayload(content);
  if (sparkParsed.report) {
    return sparkParsed.cleanContent;
  }

  const userMarkers = ['【用户问题】', '[用户问题]'];
  for (const marker of userMarkers) {
    const idx = content.lastIndexOf(marker);
    if (idx !== -1) {
      return content.slice(idx + marker.length).trim();
    }
  }

  let display = content.trim();
  const leadingTaggedBlock = /^[【\[][^\]】\n]+[】\]]\s*[\s\S]*?(?=\n\n[【\[]|$)/;
  while (leadingTaggedBlock.test(display)) {
    display = display.replace(leadingTaggedBlock, '').trim();
  }
  display = display.replace(/^(?:[【\[][^\]】\n]*[】\]]\s*\n?)+/m, '');

  return display.trim();
}

function buildMessageWithAttachments(
  userText: string,
  attachments: PendingAttachment[]
): string {
  const blocks: string[] = [];

  for (const file of attachments) {
    if (file.kind === 'text' && file.textContent) {
      blocks.push(
        `【附件: ${file.name}】\n\`\`\`\n${truncateText(file.textContent, MAX_TEXT_ATTACHMENT_CHARS)}\n\`\`\``
      );
    }
    if (file.kind === 'image' && file.previewUrl) {
      blocks.push(
        `【附件图片: ${file.name}】\n用户上传了一张图片（${file.mimeType}），请结合文字问题理解；若当前模型不支持视觉，请明确说明并给出可执行的排查建议。`
      );
    }
  }

  const trimmed = userText.trim();
  if (trimmed) {
    blocks.push(`【用户问题】\n${trimmed}`);
  }

  return blocks.join('\n\n');
}

export default function Home() {
  const chatHistory = useChatHistory();
  const [inputValue, setInputValue] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSkillSelect = (skillId: string) => {
    setSelectedSkill(skillId);
    chatHistory.setCurrentSessionId(null);
  };

  const handleNewSession = () => {
    if (selectedSkill) {
      const skill = SKILLS.find((s) => s.id === selectedSkill);
      chatHistory.createSession(skill?.name || selectedSkill);
    }
  };

  const handleAttachmentButtonClick = () => {
    fileInputRef.current?.click();
  };

  const readFileAsText = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(file, 'utf-8');
    });

  const readFileAsDataUrl = (file: File) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });

  const handleAttachmentChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';

    if (!files.length) return;

    const nextAttachments: PendingAttachment[] = [];

    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      const isImage = file.type.startsWith('image/');
      const isTextLike =
        file.type.startsWith('text/') ||
        lowerName.endsWith('.txt') ||
        lowerName.endsWith('.json') ||
        lowerName.endsWith('.csv');

      try {
        if (isImage) {
          if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) continue;
          const previewUrl = await readFileAsDataUrl(file);
          nextAttachments.push({
            id: `${Date.now()}_${file.name}`,
            name: file.name,
            kind: 'image',
            mimeType: file.type || 'image/*',
            previewUrl,
          });
        } else if (isTextLike) {
          if (file.size > MAX_TEXT_ATTACHMENT_BYTES) continue;
          const textContent = await readFileAsText(file);
          nextAttachments.push({
            id: `${Date.now()}_${file.name}`,
            name: file.name,
            kind: 'text',
            mimeType: file.type || 'text/plain',
            textContent,
          });
        }
      } catch (err) {
        console.error('附件读取失败:', file.name, err);
      }
    }

    if (nextAttachments.length) {
      setPendingAttachments((prev) => [...prev, ...nextAttachments]);
    }
  };

  const removePendingAttachment = (id: string) => {
    setPendingAttachments((prev) => prev.filter((item) => item.id !== id));
  };

  const [assistantMessages, setAssistantMessages] = useState<Record<string, string>>({});
  const [streamingGraphRefine, setStreamingGraphRefine] = useState<Record<string, GraphRefineMeta>>({});
  const [streamingSparkDiagnosis, setStreamingSparkDiagnosis] = useState<
    Record<string, DiagnosisReport>
  >({});
  const [copiedCode, setCopiedCode] = useState<string>('');

  useEffect(() => {
    scrollToBottom();
  }, [chatHistory.currentSession?.messages, assistantMessages]);

  // 代码块复制处理
  const handleCopyCode = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(''), 2000);
  };

  const chatGutterClass = 'px-8';
  const chatMainWidthClass = 'flex w-full max-w-[1280px] flex-1 flex-col min-h-0 min-w-0';
  const chatContentWidthClass = 'mx-auto w-full min-w-0 max-w-[min(880px,70vw)]';
  const assistantTextBreakClass =
    'break-words [overflow-wrap:anywhere] [word-break:break-word]';
  const assistantMessageClass =
    `w-full min-w-0 max-w-full flex-1 overflow-x-hidden text-left leading-snug ${assistantTextBreakClass}`;
  const assistantMarkdownWrapClass =
    'w-full min-w-0 break-words overflow-hidden [&>*:first-child]:mt-0 [&>*:last-child]:mb-0';

  // 自定义 Markdown 组件
  const markdownComponents = {
    code: ({ node, inline, className, children, ...props }: any) => {
      const match = (className || '').match(/language-(\S+)/);
      const lang = match?.[1] || 'text';
      const code = String(children).replace(/\n$/, '');

      if (inline) {
        return <code className="bg-slate-100 px-1.5 py-0.5 rounded text-sm font-mono text-slate-800 break-all" {...props}>{children}</code>;
      }

      return (
        <div className="relative my-1.5 max-w-full rounded-lg overflow-x-auto bg-slate-900">
          <SyntaxHighlighter language={lang} style={vscDarkPlus} customStyle={{ margin: 0, padding: '12px' }}>
            {code}
          </SyntaxHighlighter>
          <button
            onClick={() => handleCopyCode(code)}
            className="absolute top-2 right-2 p-1.5 bg-slate-700/50 hover:bg-slate-600 rounded transition-colors"
            title="复制代码"
          >
            {copiedCode === code ? <Check className="w-4 h-4 text-green-400" /> : <Copy className="w-4 h-4 text-slate-300" />}
          </button>
        </div>
      );
    },
    h1: ({ node, children, ...props }: any) => (
      <h1 className={`text-2xl font-bold mt-2 mb-1 text-slate-800 leading-snug ${assistantTextBreakClass}`} {...props}>{children}</h1>
    ),
    h2: ({ node, children, ...props }: any) => (
      <h2 className={`text-xl font-bold mt-2 mb-1 text-slate-800 leading-snug ${assistantTextBreakClass}`} {...props}>{children}</h2>
    ),
    h3: ({ node, children, ...props }: any) => {
      const text = String(children);
      const isRiskTitle = text.includes('排查与验证') || text.includes('诊断结论') || text.includes('AI 风险');
      
      if (isRiskTitle) {
        return (
          <div className="my-2 p-3 bg-amber-950/20 border-l-4 border-amber-600/30 rounded-r-lg">
            <div className="flex items-center gap-2 mb-1">
              <TriangleAlert className="w-5 h-5 text-amber-600" />
              <h3 className="text-lg font-bold text-slate-800">{children}</h3>
            </div>
          </div>
        );
      }
      return <h3 className={`text-lg font-bold mt-1.5 mb-1 text-slate-800 leading-snug ${assistantTextBreakClass}`} {...props}>{children}</h3>;
    },
    ul: ({ node, children, ...props }: any) => (
      <ul className={`list-disc list-inside space-y-0.5 my-1 text-slate-800 leading-snug ${assistantTextBreakClass}`} {...props}>{children}</ul>
    ),
    li: ({ node, children, ...props }: any) => (
      <li className={`text-slate-800 leading-snug ${assistantTextBreakClass}`} {...props}>{children}</li>
    ),
    p: ({ node, children, ...props }: any) => {
      const text = String(children).replace(/\s/g, '');
      if (!text) return null;
      return (
        <p className="text-slate-800 mb-1 last:mb-0 leading-snug break-words overflow-hidden" {...props}>{children}</p>
      );
    },
    strong: ({ node, children, ...props }: any) => (
      <strong className="font-bold text-slate-800" {...props}>{children}</strong>
    ),
  };

  const handleSendMessage = async () => {
    const hasText = Boolean(inputValue.trim());
    const hasAttachments = pendingAttachments.length > 0;
    if (!hasText && !hasAttachments) return;

    let sessionId = chatHistory.currentSessionId;
    let sessionSkill = chatHistory.currentSession?.currentSkill;

    if (!sessionId) {
      const skillId = selectedSkill ?? DEFAULT_SKILL_ID;
      if (!selectedSkill) {
        setSelectedSkill(DEFAULT_SKILL_ID);
      }
      const skill = SKILLS.find((s) => s.id === skillId);
      const newSession = chatHistory.createSession(skill?.name || skillId);
      sessionId = newSession.id;
      sessionSkill = newSession.currentSkill;
    }

    const userMessage = buildMessageWithAttachments(inputValue, pendingAttachments);

    let sparkDiagnosisReport: DiagnosisReport | undefined;
    if (sessionSkill?.includes('Spark 倾斜诊断')) {
      const appId = extractApplicationId(userMessage) || 'application_default_1';
      sparkDiagnosisReport = buildSparkDiagnosisReport(appId, userMessage);
    }

    console.log('📤 发送用户消息:', userMessage);

    chatHistory.addMessage(sessionId, {
      role: 'user',
      content: userMessage,
    });
    setInputValue('');
    setPendingAttachments([]);

    const tempId = `${sessionId}_${Date.now()}`;
    if (sparkDiagnosisReport) {
      setStreamingSparkDiagnosis((prev) => ({ ...prev, [tempId]: sparkDiagnosisReport! }));
      setAssistantMessages((prev) => ({ ...prev, [tempId]: '' }));
    }

    try {
      console.log('🔄 调用后端 /api/chat...');
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: userMessage }],
          skill: sessionSkill,
        }),
      });

      console.log('📨 后端响应状态:', response.status);

      if (!response.ok) {
        throw new Error(`API error: ${response.status}`);
      }

      const graphRefineMeta = parseGraphRefineHeaders(response);
      if (graphRefineMeta) {
        setStreamingGraphRefine((prev) => ({ ...prev, [tempId]: graphRefineMeta }));
      }

      const reader = response.body?.getReader();
      const decoder = new TextDecoder();

      if (reader) {
        console.log('📖 开始流式读取...');
        let fullContent = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            console.log('✅ 流式读取完成');
            // 流式完成后，添加到正式消息
            chatHistory.addMessage(sessionId, {
              role: 'assistant',
              content: fullContent,
              ...(graphRefineMeta ? { graphRefine: graphRefineMeta } : {}),
              ...(sparkDiagnosisReport ? { sparkDiagnosis: sparkDiagnosisReport } : {}),
            });
            setAssistantMessages((prev) => ({
              ...prev,
              [tempId]: '',
            }));
            setStreamingGraphRefine((prev) => {
              const next = { ...prev };
              delete next[tempId];
              return next;
            });
            setStreamingSparkDiagnosis((prev) => {
              const next = { ...prev };
              delete next[tempId];
              return next;
            });
            break;
          }

          const chunk = decoder.decode(value, { stream: true });
          fullContent += chunk;

          // 实时更新临时显示
          setAssistantMessages(prev => ({
            ...prev,
            [tempId]: fullContent
          }));
        }
      }
    } catch (error) {
      console.error('❌ Chat error:', error);
      chatHistory.addMessage(sessionId, {
        role: 'assistant',
        content: `❌ 错误: ${error instanceof Error ? error.message : '未知错误'}`,
      });
    }
  };

  const currentSkill = SKILLS.find((s) => s.id === selectedSkill);

  return (
    <div className="h-screen w-screen bg-[#F8FAFD] text-slate-800 flex overflow-hidden gap-8">
      {/* 左侧边栏 */}
      <div className="w-[280px] bg-[#F6F8FB] border-r border-slate-300/50 flex flex-col">
        {/* Logo 区 */}
        <div className="px-6 py-5 border-b border-white/40 flex items-center gap-3">
          <Hexagon 
            className="w-5 h-5 text-[#5B8CFF] drop-shadow-[0_0_8px_rgba(91,140,255,0.18)] transition-all duration-200 hover:text-[#4F7CFF] hover:drop-shadow-[0_0_12px_rgba(91,140,255,0.28)]" 
            strokeWidth={1.5} 
          />
          <h1 className="text-sm font-semibold text-slate-800">Data-AI-Copilot</h1>
        </div>

        {/* Skill 切换区 */}
        <div className="px-4 pt-5 pb-10 border-b border-white/40">
          <p className="text-xs text-slate-600 mb-10 px-2 font-medium">技能选择</p>
          <div className="space-y-[22px]">
            {SKILLS.map((skill) => {
              const IconComponent = skill.icon;
              return (
                <button
                  key={skill.id}
                  onClick={() => handleSkillSelect(skill.id)}
                  className={`w-full min-h-[72px] max-h-[84px] px-3 py-2.5 rounded-lg text-sm transition-[transform,box-shadow,background-color] duration-200 ease-out ${
                    selectedSkill === skill.id
                      ? 'bg-white border border-[#B9CCFF] shadow-md hover:-translate-y-[1px] hover:shadow-[0_4px_14px_rgba(15,23,42,0.08)]'
                      : 'bg-white/65 border border-slate-200/40 shadow-[0_1px_3px_rgba(15,23,42,0.04)] hover:bg-white hover:-translate-y-[2px] hover:shadow-[0_3px_10px_rgba(15,23,42,0.06),0_1px_2px_rgba(15,23,42,0.04)]'
                  }`}
                >
                  <div className="flex items-start gap-2">
                    <div className={`w-7 h-7 rounded-md ${skill.bgColor} flex items-center justify-center flex-shrink-0`}>
                      <IconComponent 
                        className={`w-3.5 h-3.5 ${skill.iconColor}`}
                      />
                    </div>
                    <div className="flex-1 min-w-0 text-left">
                      <span className="block text-sm font-medium text-slate-800 leading-tight">
                        {skill.name}
                      </span>
                      <span className="block text-sm text-slate-500 mt-0.5 leading-snug">
                        {skill.description}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 历史会话区 */}
        <div className="flex-1 flex flex-col min-h-0 px-4 pt-10 pb-7 overflow-hidden">
          <p className="text-xs text-slate-600 mb-5 px-2 font-medium">会话历史</p>
          <div className="h-[180px] min-h-[180px] shrink-0 overflow-y-auto overflow-x-hidden space-y-1 overscroll-contain">
            {chatHistory.sessions
              .filter((s) => !selectedSkill || s.currentSkill.includes(selectedSkill))
              .map((session) => (
                <div
                  key={session.id}
                  className={`group px-2.5 py-1 rounded-lg text-xs cursor-pointer transition-colors duration-150 flex justify-between items-center gap-1.5 border-l-2 ${
                    chatHistory.currentSessionId === session.id
                      ? 'bg-white/90 text-slate-800 border-[#4F7CFF] pl-2'
                      : 'bg-transparent text-slate-600 border-transparent hover:bg-white/55 pl-2'
                  }`}
                  onClick={() => chatHistory.setCurrentSessionId(session.id)}
                >
                  <span className="truncate flex-1 leading-snug">{session.title}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      chatHistory.deleteSession(session.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 transition-opacity duration-150 p-0.5 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-slate-400 hover:text-red-500" />
                  </button>
                </div>
              ))}
          </div>

          {/* 新建按钮 */}
          <button
            onClick={handleNewSession}
            disabled={!selectedSkill}
            className="w-full mt-7 px-4 py-2.5 rounded-xl text-sm bg-white/70 border border-slate-200/80 text-slate-600 hover:bg-white hover:shadow-md hover:text-slate-800 hover:-translate-y-[1px] disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200 flex items-center justify-center gap-2 shadow-sm"
          >
            <Plus className="w-4 h-4" />
            新建诊断
          </button>
        </div>
      </div>

      {/* 右侧主对话区 */}
      <div 
        className="flex w-full flex-1 flex-col min-h-0 items-center bg-[#F8FAFD]"
        style={{
          backgroundImage: 'radial-gradient(circle at center, rgba(79,124,255,0.08), transparent 60%)'
        }}
      >
        <div className={chatMainWidthClass}>
        {/* 顶部栏 */}
        <div className="shrink-0 border-b border-slate-200/45 bg-white/35 px-8 flex items-center py-3.5 pb-5">
          <div className={`${chatContentWidthClass} flex w-full items-center justify-between`}>
            <div>
              <p className="text-base font-semibold tracking-tight text-slate-800">
                {currentSkill?.name || 'Data-AI-Copilot'}
              </p>
              <p className="text-xs text-slate-400 mt-0.5">
                {chatHistory.currentSession?.title || 'AI-powered data skew analysis assistant'}
              </p>
            </div>
            <div className="flex items-center gap-1.5 rounded-full border border-slate-200/50 bg-white/55 px-2 py-0.5">
              <div className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[11px] leading-none text-slate-400">在线</span>
            </div>
          </div>
        </div>

        {/* 聊天消息区 */}
        <div className="flex-1 min-h-0 overflow-y-auto min-w-0">
          {chatHistory.currentSession?.messages.length ? (
            <div className={`flex flex-col ${chatGutterClass} pt-5 pb-24`}>
              <div className={chatContentWidthClass}>
              {(chatHistory.currentSession?.messages ?? []).map((msg, index) => {
                const sessionMessages = chatHistory.currentSession?.messages ?? [];
                const prevMsg = index > 0 ? sessionMessages[index - 1] : null;
                const isSameRole = prevMsg?.role === msg.role;
                const spacing = index === 0 ? '' : isSameRole ? 'mt-3' : 'mt-6';
                const legacySpark = parseSparkDiagnosisPayload(msg.content);
                const sparkReport =
                  msg.role === 'assistant'
                    ? msg.sparkDiagnosis ?? legacySpark.report ?? undefined
                    : undefined;

                return (
                  <div
                    key={msg.id}
                    className={`flex w-full min-w-0 items-start ${
                      msg.role === 'user' ? 'justify-end' : 'justify-start'
                    } ${spacing}`}
                  >
                    <div
                      className={
                        msg.role === 'user'
                          ? 'max-w-xl shrink-0 px-5 py-3.5 rounded-2xl bg-gradient-to-br from-blue-500 to-blue-600 text-white shadow-[0_2px_10px_rgba(37,99,235,0.25)]'
                          : `${assistantMessageClass} max-w-3xl w-full`
                      }
                    >
                      {msg.role === 'user' ? (
                        <div className="text-white whitespace-pre-wrap break-words">
                          {getUserMessageDisplayContent(msg.content)}
                        </div>
                      ) : (
                        <>
                          {sparkReport && <SparkDiagnosisPanel report={sparkReport} />}
                          {msg.graphRefine && <GraphRefineBadge meta={msg.graphRefine} />}
                          {msg.content ? (
                            <div className={assistantMarkdownWrapClass}>
                              <ReactMarkdown components={markdownComponents}>
                                {msg.content}
                              </ReactMarkdown>
                            </div>
                          ) : null}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              {Array.from(
                new Set([
                  ...Object.keys(assistantMessages),
                  ...Object.keys(streamingSparkDiagnosis),
                ])
              ).map((key) => {
                const content = assistantMessages[key] ?? '';
                if (!content && !streamingSparkDiagnosis[key]) return null;
                return (
                  <div key={key} className="flex w-full min-w-0 items-start justify-start mt-6">
                    <div className={`${assistantMessageClass} max-w-3xl w-full`}>
                      {streamingSparkDiagnosis[key] && (
                        <SparkDiagnosisPanel report={streamingSparkDiagnosis[key]} />
                      )}
                      {streamingGraphRefine[key] && (
                        <GraphRefineBadge meta={streamingGraphRefine[key]} />
                      )}
                      {content ? (
                        <div className={assistantMarkdownWrapClass}>
                          <ReactMarkdown components={markdownComponents}>
                            {content}
                          </ReactMarkdown>
                        </div>
                      ) : null}
                      {content ? (
                        <span className="inline-block animate-pulse text-slate-800">▌</span>
                      ) : null}
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
              </div>
            </div>
          ) : (
            <div className={`flex flex-col ${chatGutterClass} pt-14 pb-8`}>
              <div className={`${chatContentWidthClass} flex flex-col items-center`}>
              <div className="mb-8 relative">
                <div className="absolute inset-0 rounded-full bg-gradient-to-r from-blue-400 to-purple-400 opacity-0 blur-3xl animate-pulse" />
                <Sparkles className="w-16 h-16 text-slate-300" strokeWidth={1} />
              </div>
              <h2 className="text-2xl font-semibold text-slate-700 mb-2">
                Data-AI-Copilot
              </h2>
              <p className="text-sm text-slate-500 mb-4">
                Analyze. Detect. Optimize.
              </p>
              <p className="text-xs text-slate-400">
                开始一次新的智能分析
              </p>
              </div>
            </div>
          )}
        </div>

        {/* 输入框容器 */}
        <div 
          className={`shrink-0 ${chatGutterClass} pt-4 pb-6 bg-[#F3F6FA] backdrop-blur-xl border-t border-white/60`}
          style={{
            backgroundImage: 'linear-gradient(to top, rgba(255,255,255,0.72), rgba(255,255,255,0))',
            backgroundBlendMode: 'overlay'
          }}
        >
          <div className={chatContentWidthClass}>
            {!chatHistory.currentSession && (
              <p className="mb-2 text-sm text-slate-400">
                直接输入问题即可开始新诊断
              </p>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept={FILE_INPUT_ACCEPT}
              multiple
              className="hidden"
              onChange={handleAttachmentChange}
            />
            {pendingAttachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {pendingAttachments.map((file) => (
                  <div
                    key={file.id}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200/80 bg-white/90 px-2 py-1 text-xs text-slate-600 shadow-sm"
                  >
                    {file.kind === 'image' && file.previewUrl ? (
                      <img
                        src={file.previewUrl}
                        alt={file.name}
                        className="h-6 w-6 rounded object-cover"
                      />
                    ) : file.kind === 'text' ? (
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    ) : (
                      <ImageIcon className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                    <span className="max-w-[140px] truncate">{file.name}</span>
                    <button
                      type="button"
                      onClick={() => removePendingAttachment(file.id)}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                      aria-label={`移除附件 ${file.name}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="relative w-full">
              <button
                type="button"
                onClick={handleAttachmentButtonClick}
                className="absolute left-3.5 top-1/2 z-10 -translate-y-1/2 text-slate-400 hover:text-slate-600 hover:-translate-y-[1px] transition-all duration-200"
                aria-label="上传附件"
              >
                <Paperclip className="w-5 h-5" />
              </button>
              <input
                type="text"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleSendMessage();
                  }
                }}
                placeholder="输入消息..."
                className="w-full h-14 bg-white border border-slate-300/70 rounded-2xl py-3 pl-11 pr-11 text-slate-800 placeholder:text-slate-400 shadow-[0_0_0_1px_rgba(148,163,184,0.28),0_1px_2px_rgba(15,23,42,0.05),0_4px_12px_rgba(15,23,42,0.04)] focus:outline-none focus:border-blue-300 focus:shadow-[0_0_0_4px_rgba(59,130,246,0.08)] hover:border-slate-400/50 hover:shadow-[0_10px_30px_rgba(15,23,42,0.06)] transition-all duration-200"
              />
              <button
                type="button"
                onClick={handleSendMessage}
                disabled={!inputValue.trim() && pendingAttachments.length === 0}
                className="absolute right-3.5 top-1/2 z-10 -translate-y-1/2 text-slate-400 hover:text-blue-500 hover:bg-blue-50 p-1.5 rounded-lg hover:-translate-y-[1px] disabled:opacity-50 disabled:cursor-not-allowed transition-all duration-200"
              >
                <Send className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  );
}
