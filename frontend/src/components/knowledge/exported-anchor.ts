/** The plain-text HTML anchors used in exported attachment tables and properties. */
import { canParseUrl } from './util';

export function exportedAnchor(source: string) {
  const match = /^<a\s+((?:"[^"]*"|'[^']*'|[^'">])*)>([^<]*)<\/a\s*>$/i.exec(source.trim());
  if (!match) return;
  const attributes = new Map<string, string>();
  for (const attr of match[1].matchAll(/(?:^|\s+)([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?(?=\s|$)/g)) {
    attributes.set(attr[1].toLowerCase(), attr[2] ?? attr[3] ?? '');
  }
  const href = attributes.get('href')?.trim().replace(/&amp;/g, '&');
  if (!href || !canParseUrl(href, 'https://knowledge.local')) return;
  const url = new URL(href, 'https://knowledge.local');
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  return { href, label: match[2].replace(/&amp;/g, '&'), download: attributes.get('download') };
}
