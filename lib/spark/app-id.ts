/** 从用户输入中提取 Spark Application ID（客户端/服务端均可引用，无 Node fs 依赖） */
const APP_ID_PATTERN =
  /application_\d{13}_\d{4}(?:_(?:oom|skew|join|small))?/i;

export function extractApplicationId(text: string): string | null {
  const match = text.match(APP_ID_PATTERN);
  return match ? match[0] : null;
}

export function resolveEffectiveAppId(appId: string, userInput: string): string {
  const trimmed = appId.trim();
  if (trimmed) return trimmed;
  return extractApplicationId(userInput) ?? 'application_0000000000000_0000';
}
