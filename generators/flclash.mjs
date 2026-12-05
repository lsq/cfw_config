import { genFlclashNode } from '../lib/fetchFlclashnode.mjs';

export async function generateProviders() {
  const generated = await genFlclashNode(undefined);
  return generated.map((item) => ({
    name: item.name,
    type: item.type === 'base64' ? 'base64' : 'yaml',
    url: item.url,
    mode: 'normal',
  }));
}
