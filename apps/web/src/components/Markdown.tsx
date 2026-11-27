import { Fragment, type ReactNode } from 'react';

/**
 * Renderizador de um subconjunto de Markdown (o que o assistente produz):
 * títulos ###, parágrafos, listas, tabelas, **negrito**, _itálico_, `código` e
 * links `[texto](https://...)` (abrem em nova aba; só https).
 * Gera elementos React — nunca injeta HTML, então não há risco de XSS.
 */
export function Markdown({ text }: { text: string }) {
  return <div className="space-y-3 text-[15px] leading-relaxed text-stone-800">{parseBlocks(text)}</div>;
}

function inline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Itálico só com `_` fora de palavras (não quebra `nomes_com_underline`) e sem código dentro.
  // Links só `[texto](https://...)`: outros esquemas (javascript:, data:) nem são reconhecidos.
  const pattern = /(\[[^\]]+\]\(https:\/\/[^\s)]+\)|\*\*[^*]+\*\*|`[^`]+`|(?<!\w)_(?=\S)[^_`]+?_(?!\w))/g;
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const token = match[0];
    const key = `${keyPrefix}-${i++}`;
    const link = /^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/.exec(token);
    if (link) {
      nodes.push(
        <a
          key={key}
          href={link[2]}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-indigo-600 underline decoration-indigo-300 underline-offset-2 hover:text-indigo-800 hover:decoration-indigo-500"
        >
          {inline(link[1]!, `${key}-a`)}
        </a>,
      );
    } else if (token.startsWith('**')) nodes.push(<strong key={key} className="font-semibold text-stone-900">{token.slice(2, -2)}</strong>);
    else if (token.startsWith('`')) nodes.push(<code key={key} className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[13px]">{token.slice(1, -1)}</code>);
    // Itálico pode conter links e negrito (ex.: nota com link para a documentação).
    else nodes.push(<em key={key} className="text-stone-500">{inline(token.slice(1, -1), `${key}-em`)}</em>);
    last = index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());

function parseBlocks(text: string): ReactNode[] {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';

    if (line.trim() === '') {
      i++;
      continue;
    }

    // Separador (ex.: entre o registro gravado e a próxima rodada de um comando contínuo).
    if (/^\s*---+\s*$/.test(line)) {
      blocks.push(<hr key={key++} className="border-stone-200" />);
      i++;
      continue;
    }

    if (line.startsWith('### ') || line.startsWith('## ')) {
      blocks.push(
        <h3 key={key++} className="text-base font-semibold text-stone-900">
          {inline(line.replace(/^#+\s/, ''), `h${key}`)}
        </h3>,
      );
      i++;
      continue;
    }

    if (line.trim().startsWith('|')) {
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('|')) {
        const current = lines[i] ?? '';
        if (!/^\s*\|?\s*:?-{2,}/.test(current)) rows.push(splitRow(current));
        i++;
      }
      const [header, ...body] = rows;
      const k = key++;
      blocks.push(
        <div key={k} className="overflow-x-auto rounded-xl border border-stone-200">
          <table className="w-full min-w-max border-collapse text-sm">
            {header && (
              <thead className="bg-stone-50 text-left text-xs font-medium uppercase tracking-wide text-stone-500">
                <tr>
                  {header.map((cell, c) => (
                    <th key={c} className="px-3 py-2 font-medium">{inline(cell, `th${k}-${c}`)}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-stone-100">
              {body.map((row, r) => (
                <tr key={r} className="hover:bg-stone-50/60">
                  {row.map((cell, c) => (
                    <td key={c} className="px-3 py-2 tabular-nums">{inline(cell, `td${k}-${r}-${c}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (/^\s*[-*] /.test(line) || /^\s*\d+\. /.test(line)) {
      const ordered = /^\s*\d+\. /.test(line);
      const items: string[] = [];
      while (i < lines.length && (ordered ? /^\s*\d+\. /.test(lines[i] ?? '') : /^\s*[-*] /.test(lines[i] ?? ''))) {
        items.push((lines[i] ?? '').replace(/^\s*(?:[-*]|\d+\.)\s/, ''));
        i++;
      }
      const k = key++;
      const ListTag = ordered ? 'ol' : 'ul';
      blocks.push(
        <ListTag key={k} className={`space-y-1 pl-5 ${ordered ? 'list-decimal' : 'list-disc'} marker:text-stone-400`}>
          {items.map((item, n) => (
            <li key={n}>{inline(item, `li${k}-${n}`)}</li>
          ))}
        </ListTag>,
      );
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < lines.length &&
      (lines[i] ?? '').trim() !== '' &&
      !/^(#{2,3} |\s*\||\s*[-*] |\s*\d+\. |\s*---+\s*$)/.test(lines[i] ?? '')
    ) {
      paragraph.push(lines[i] ?? '');
      i++;
    }
    const k = key++;
    blocks.push(
      <p key={k}>
        {paragraph.map((p, n) => (
          <Fragment key={n}>
            {n > 0 && <br />}
            {inline(p, `p${k}-${n}`)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return blocks;
}
