import OpenAI from 'openai';

export function getModelSize(id: string): number {
  // Try precise match for MoE (e.g. 8x7b)
  const moeMatch = id.match(/(\d+)x(\d+)b/i);
  if (moeMatch) {
    return parseInt(moeMatch[1], 10) * parseInt(moeMatch[2], 10);
  }

  // Standard match (e.g. 70b, 8b)
  const match = id.match(/(\d+)b/i);
  if (match) {
    return parseInt(match[1], 10);
  }

  return 0; // Unknown size
}

export function filterAndSortGroqModels(ids: string[]): string[] {
  const filtered = ids.filter(
    (id) =>
      (id.startsWith('llama-') ||
        id.startsWith('gemma') ||
        id.startsWith('mixtral') ||
        id.startsWith('qwen/') ||
        id.startsWith('meta-llama/llama-') ||
        id.startsWith('openai/')) &&
      !id.includes('safeguard') &&
      !id.includes('prompt-guard'),
  );

  return filtered.sort((a, b) => {
    const sizeA = getModelSize(a);
    const sizeB = getModelSize(b);
    if (sizeB !== sizeA) {
      return sizeB - sizeA; // Descending
    }
    return a.localeCompare(b);
  });
}

export async function fetchGroqModels(apiKey: string): Promise<string[]> {
  try {
    const client = new OpenAI({
      apiKey,
      baseURL: 'https://api.groq.com/openai/v1',
      dangerouslyAllowBrowser: false, // Main process
    });

    const response = await client.models.list();
    return filterAndSortGroqModels(response.data.map((m) => m.id));
  } catch (error) {
    console.error('[GroqModelCatalog] Failed to fetch Groq models:', error);
    throw error;
  }
}
