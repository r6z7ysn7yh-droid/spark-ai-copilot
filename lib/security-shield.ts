const PHONE_PATTERN = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const ID_CARD_PATTERN = /(?<!\d)\d{17}[\dXx](?!\d)/g;
const EMAIL_PATTERN = /(?<![\w.+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?![\w.-])/g;

const CORE_TABLE_NAMES = ['dwd_trade_order_detail', 'dwd_user_click_log_di'] as const;
const OBFUSCATED_SUFFIXES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'] as const;

export function maskPrivacyData(text: string): string {
  return text
    .replace(PHONE_PATTERN, '[MASKED_PHONE]')
    .replace(ID_CARD_PATTERN, '[MASKED_ID]')
    .replace(EMAIL_PATTERN, '[MASKED_EMAIL]');
}

export class TableObfuscator {
  private readonly realToObfuscated = new Map<string, string>();
  private readonly obfuscatedToReal = new Map<string, string>();
  private obfuscatedCounter = 0;

  private allocateObfuscatedName(realTable: string): string {
    const existing = this.realToObfuscated.get(realTable);
    if (existing) return existing;

    const suffix = OBFUSCATED_SUFFIXES[this.obfuscatedCounter] ?? `_${this.obfuscatedCounter + 1}`;
    this.obfuscatedCounter += 1;

    const obfuscated = `obfuscated_table_${suffix}`;
    this.realToObfuscated.set(realTable, obfuscated);
    this.obfuscatedToReal.set(obfuscated, realTable);
    return obfuscated;
  }

  obfuscateTables(text: string): string {
    let result = text;
    for (const tableName of CORE_TABLE_NAMES) {
      if (!result.includes(tableName)) continue;
      const obfuscated = this.allocateObfuscatedName(tableName);
      result = result.split(tableName).join(obfuscated);
    }
    return result;
  }

  restoreTables(text: string): string {
    let result = text;
    for (const [obfuscated, realTable] of this.obfuscatedToReal) {
      if (result.includes(obfuscated)) {
        result = result.split(obfuscated).join(realTable);
      }
    }
    return result;
  }

  getMappings(): ReadonlyMap<string, string> {
    return new Map(this.realToObfuscated);
  }
}
