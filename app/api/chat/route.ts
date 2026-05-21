import { NextRequest, NextResponse } from 'next/server';
import {
  getStaticSOP,
  getWarehouseDictionaryWithMeta,
  extractApplicationId,
  type WarehouseGraphRefineMeta,
} from '@/lib/mcp-engine';
import { buildSparkContext } from '@/lib/spark/scenario-matcher';
import { inspectAndRewriteSQL } from '@/lib/sql-sandbox';
import { maskPrivacyData, TableObfuscator } from '@/lib/security-shield';

const CONCISE_OUTPUT_RULE = `
【输出篇幅硬性约束】
- 全文控制在 800 字以内（中文），使用短段落或 bullet，不超过 3 个一级小节。
- 禁止重复罗列诊断单/规则引擎已给出的指标与日志；只补充结论与动作。
- 仅输出 Top3 可执行建议 + 必要 SQL/参数片段；不要长篇铺垫、不要多级嵌套列表、不要宽表格。
`;

function resolveSkillKey(skill?: string): string {
  if (!skill) return 'default';
  if (skill.includes('Spark 倾斜诊断')) return 'Spark 倾斜诊断';
  if (skill.includes('数仓资产管家')) return '数仓资产管家';
  if (skill.includes('智能 SQL 降本评审')) return '智能 SQL 降本评审';
  return 'default';
}

export async function POST(req: NextRequest) {
  try {
    const { messages, skill } = await req.json();

    if (!messages || !Array.isArray(messages)) {
      return NextResponse.json({ error: 'Invalid messages format' }, { status: 400 });
    }

    const obfuscator = new TableObfuscator();
    const shieldText = (text: string) =>
      obfuscator.obfuscateTables(maskPrivacyData(text));

    const lastUserMessage = messages[messages.length - 1]?.content || '';
    let enhancedUserMessage = lastUserMessage;
    let systemPrompt: string;
    let graphRefineMeta: WarehouseGraphRefineMeta | null = null;

    switch (resolveSkillKey(skill)) {
      case 'Spark 倾斜诊断': {
        const appId = extractApplicationId(lastUserMessage);
        const sparkContext = buildSparkContext(
          appId || 'application_default_1',
          lastUserMessage
        );
        enhancedUserMessage = sparkContext.enhancedPrompt;
        console.log(
          '📊 Spark 规则引擎判定场景:',
          sparkContext.report.finalScenario,
          sparkContext.report.parserOverride ? `(覆写自 ${sparkContext.report.mockScenario})` : '',
          `| 知识库注入: 案例${sparkContext.report.knowledge.caseCount} 参数${sparkContext.report.knowledge.presetCount} 反模式${sparkContext.report.knowledge.antiPatternCount}`
        );
        const sopContent = getStaticSOP();
        systemPrompt = `你是一位大数据 Spark 优化专家。

【Spark 调优核心知识库 · SOP】
${sopContent}

【扩展知识库说明】
用户消息中已按 finalScenario 裁剪注入：spark_case_library.json（相似案例）、spark_param_presets.json（参数预设）、spark_anti_patterns.md（反模式）。请优先引用这些片段与 SOP，交叉验证后给出建议。

你的职责：
1. 根据系统诊断上下文，给出精炼的根因判断（用户已在界面看到结构化诊断单，勿复述指标）
2. 结合案例库与参数预设给出 Top3 可执行优化动作
3. 若命中反模式，必须明确指出并给出改写方向
4. 必要时附最短 SQL/参数片段
${CONCISE_OUTPUT_RULE}`;
        break;
      }
      case '数仓资产管家': {
        const { content: dictContent, meta } = getWarehouseDictionaryWithMeta(lastUserMessage);
        graphRefineMeta = meta;
        console.log('📐 隐形图谱炼化成果 - 压缩后字典体积:', dictContent.length, '字节');
        systemPrompt = `你是一个极客风的数据资产管家。请严格基于提供的 JSON 数据字典，回答用户关于表口径、字段和上下游依赖的提问。若提及别名（如交易表），请主动纠正为物理表名。

【数据字典】
${dictContent}
${CONCISE_OUTPUT_RULE}`;
        break;
      }
      case '智能 SQL 降本评审': {
        const userSql = lastUserMessage;
        const inspection = inspectAndRewriteSQL(userSql);

        if (inspection.isViolated) {
          enhancedUserMessage = `[静态规则引擎审查报告（${inspection.riskLevel}）：${inspection.report}，加盐重构骨架：${inspection.contextSuggestion || '无'}]\n\n${userSql}`;
        }

        systemPrompt =
          '你现在的核心任务是，结合前置静态规则引擎给出的审查报告（包含具体的拦截理由和加盐骨架），对用户的 SQL 进行精炼剖析并给出正确 SQL。不要无视规则引擎的警告！请使用高傲且专业的 DBA 语气。' +
          CONCISE_OUTPUT_RULE;
        break;
      }
      default:
        systemPrompt =
          '你是一位通用研发助手，擅长解答软件工程、数据开发与系统设计问题。请给出简洁、准确、可落地的建议。' +
          CONCISE_OUTPUT_RULE;
        break;
    }

    enhancedUserMessage = shieldText(enhancedUserMessage);

    messages.forEach((msg: { role: string; content?: string }, index: number) => {
      if (typeof msg.content === 'string') {
        messages[index] = { ...msg, content: shieldText(msg.content) };
      }
    });

    console.log('🔄 调用 DeepSeek API...');
    console.log('API Key:', process.env.DEEPSEEK_API_KEY ? '已配置' : '未配置');

    // 调用 DeepSeek API
    const deepseekResponse = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.DEEPSEEK_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'deepseek-chat',
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: enhancedUserMessage }
        ],
        stream: true,
        temperature: 0.5,
        max_tokens: 1200,
      }),
    });

    console.log('📨 DeepSeek 响应状态:', deepseekResponse.status);

    if (!deepseekResponse.ok) {
      const errorText = await deepseekResponse.text();
      console.error('❌ DeepSeek API 错误:', deepseekResponse.status, errorText);
      return NextResponse.json(
        { error: `DeepSeek API error: ${deepseekResponse.status} - ${errorText}` },
        { status: deepseekResponse.status }
      );
    }

    const streamHeaders: Record<string, string> = {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    };

    if (graphRefineMeta) {
      streamHeaders['X-Graph-Refined'] = 'true';
      streamHeaders['X-Graph-Pruned-Bytes'] = String(graphRefineMeta.prunedBytes);
      streamHeaders['X-Graph-Full-Bytes'] = String(graphRefineMeta.fullBytes);
      streamHeaders['X-Graph-Table-Count'] = String(graphRefineMeta.tableCount);
      streamHeaders['X-Graph-Saved-Percent'] = String(graphRefineMeta.savedPercent);
      streamHeaders['X-Graph-Fallback'] = String(graphRefineMeta.usedFallback);
      streamHeaders['X-Graph-Tables'] = graphRefineMeta.activeTables.join(',');
    }

    // 返回流式响应
    return new NextResponse(
      new ReadableStream({
        async start(controller) {
          const reader = deepseekResponse.body?.getReader();
          const decoder = new TextDecoder();

          if (!reader) {
            controller.close();
            return;
          }

          try {
            let buffer = '';
            let streamAccumulated = '';
            let streamSentLength = 0;
            while (true) {
              const { done, value } = await reader.read();
              if (done) {
                console.log('✅ 流式读取完成');
                break;
              }

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');

              // 保留最后一行（可能不完整）
              buffer = lines.pop() || '';

              for (const line of lines) {
                if (line.startsWith('data: ')) {
                  const data = line.slice(6);
                  if (data === '[DONE]') {
                    console.log('📝 数据流结束标记收到');
                    continue;
                  }
                  
                  try {
                    const json = JSON.parse(data);
                    const content = json.choices?.[0]?.delta?.content;
                    if (content) {
                      streamAccumulated += content;
                      const restored = obfuscator.restoreTables(streamAccumulated);
                      const delta = restored.slice(streamSentLength);
                      streamSentLength = restored.length;
                      if (delta) {
                        controller.enqueue(new TextEncoder().encode(delta));
                      }
                    }
                  } catch (e) {
                    // 忽略 JSON 解析错误
                  }
                }
              }
            }
            controller.close();
          } catch (error) {
            console.error('❌ 流处理错误:', error);
            controller.error(error);
          }
        },
      }),
      {
        status: 200,
        headers: streamHeaders,
      }
    );
  } catch (error) {
    console.error('❌ Chat API 错误:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
