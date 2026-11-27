# PlanejAI

Assistente pedagógico inteligente: o professor administra escolas, turmas, alunos, frequência, notas e planejamentos pelo chat.

- **Comandos `/` (sem IA):** operações de rotina (cadastrar turma, alunos, lançar nota…) são diálogos guiados executados pela API: perguntam campo a campo, pedem confirmação e gravam no banco. Não gastam tokens.
- **IA (Google Gemini):** só o `/pesquisar` gasta tokens. Cada professor usa a **própria** chave do Gemini, cadastrada pelo chat com `/configurar-ia` (que mostra o passo a passo para obtê-la no Google AI Studio).
- **Tudo local:** o banco de dados fica numa pasta do computador (`C:\PlanejAI`). Sem Docker, sem servidor de banco, sem nuvem.

## Para os professores: PlanejAI.exe

`npm run build:exe` gera `release/PlanejAI.exe` (~110 MB, Windows) e um `LEIA-ME.txt`. Basta copiar o `.exe`
para o computador do professor: não precisa instalar Node, Docker nem banco de dados.

**Manual do professor:** `docs/manual/Manual-do-Professor-PlanejAI.pdf` (cópia em `release/`). A fonte é
`docs/manual/manual-do-professor.html` e as imagens ficam em `docs/manual/img` (telas com dados fictícios). Para gerar o
PDF de novo, imprima o HTML pelo Edge/Chrome em A4, sem cabeçalho e rodapé do navegador.

- Dois cliques abrem uma janela de console e o navegador em `http://127.0.0.1:3790`. Fechar a janela encerra o sistema.
- No primeiro acesso, o sistema pede o nome do professor e da escola. Não há dados de exemplo.
- **Várias escolas:** o seletor no topo da tela lista as escolas do professor e tem "+ Adicionar escola…".
  A escola escolhida filtra o painel, o resumo, o assistente e os comandos `/` (ex.: `/cadastrar-turma` grava
  nela sem perguntar; `/cadastrar-alunos` só oferece turmas dela). "Todas as escolas" aparece com mais de uma.
  A escolha fica salva no navegador.
- Na primeira execução é criada a pasta **`C:\PlanejAI`**, onde fica tudo:
  - `C:\PlanejAI\dados\` — banco de dados (escolas, turmas, alunos, notas, auditoria…);
  - `C:\PlanejAI\planejai.key` — chave gerada na hora, que cifra as chaves de IA guardadas no banco.
  - Sem permissão para criar a pasta em `C:\`, usa `%LOCALAPPDATA%\PlanejAI`. Para outra pasta: `PlanejAI.exe --pasta=D:\Dados\PlanejAI`.
- **Tema claro/escuro:** seletor no rodapé da barra lateral (Claro, Escuro ou Sistema, que segue o Windows).
  A escolha fica salva no navegador. Implementação: `apps/web/src/index.css` redefine as cores do Tailwind sob a
  classe `.dark`; `public/theme-init.js` aplica o tema antes da página aparecer.
- Backup = fechar o sistema e copiar a pasta `C:\PlanejAI` inteira.
- Abrir o `.exe` com o sistema já aberto só abre o navegador (nunca dois processos no mesmo banco).
- O histórico das conversas do chat fica no navegador (localStorage), não na pasta.
- O executável não é assinado digitalmente: o Windows SmartScreen pode pedir "Mais informações → Executar assim mesmo".

**Ícone:** a fonte é `apps/web/public/favicon.svg` (guia do navegador e logo do app). O `.exe` usa `scripts/assets/planejai.ico`,
aplicado pelo `rcedit` no build, junto com o nome "PlanejAI" que aparece no Explorer e no Gerenciador de Tarefas.

Como funciona: Node Single Executable Application (`scripts/build-exe.mjs`). A API é empacotada pelo esbuild e,
junto, vão embutidos o frontend (`vite build --mode desktop`, servido na mesma origem da API), as migrations e os
binários do PGlite. O ponto de entrada é `apps/api/src/desktop.ts`. Gere o `.exe` numa máquina Windows com Node 24+.

## Comandos do chat

Digite `/` na caixa de mensagem para ver a lista. O registro fica em `packages/shared/src/commands.ts`
(menu do frontend) e as implementações em `apps/api/src/modules/commands/`.

| Comando | O que faz |
|---|---|
| `/cadastrar-turma` | Cria a turma e vincula o professor a uma disciplina nela (cria a disciplina se for nova) |
| `/cadastrar-alunos` | Cadastra e matricula até 60 alunos de uma vez numa turma do professor (um por linha, `Nome; matrícula` opcional). Matrícula já existente na escola reaproveita o cadastro; quem já está na turma é ignorado |
| `/cadastrar-aula` | Registra uma aula de uma turma/disciplina sua (data e conteúdo). Data até hoje = aula dada: todos os alunos ativos ficam presentes. Data futura = aula prevista, sem chamada. Várias no mesmo dia viram 1ª, 2ª aula… Aceita `hoje`, `ontem`, `segunda`, `25/11` |
| `/cadastrar-falta` | Chamada de uma aula: envie quem faltou, um por linha (`Nome` ou `Nome; justificada`), ou `ninguém`. Os demais ficam presentes. Refazer corrige a chamada anterior (a auditoria guarda o valor antigo). Se não houver aula no dia, ela é registrada junto |
| `/cadastrar-avaliacao` | Cadastra uma avaliação de uma turma/disciplina sua: nome, data, horário (opcional), nota máxima (padrão 10) e peso (padrão 1). O tipo (prova, trabalho, teste…) vem do nome e o bimestre, da data. Se a escola não tiver bimestres no ano, cria os 4 padrão (jan–abr, mai–jul, ago–set, out–dez). Nome repetido na mesma turma/disciplina é recusado |
| `/lancar-nota` | Lança ou corrige notas de uma avaliação do professor (um aluno por linha, `Nome; nota`; aceita parte do nome ou matrícula). Correções aparecem com o valor anterior na confirmação |
| `/editar` | Corrige escola (nome, cidade, UF, rede), turma (nome, série, turno), aluno (nome, matrícula), aula (data, conteúdo) ou avaliação (nome, data, horário, nota máxima, peso). Um campo por vez, com "antes → depois" na confirmação. Aceita `/editar turma` etc. |
| `/excluir` | Apaga escola, turma, aula ou avaliação (exclusão definitiva, com o que sai junto na confirmação; escola/turma com dados pedem o nome digitado; a única escola não pode ser excluída). Aluno: transferência/desistência encerram a matrícula e mantêm o histórico; "apagar o cadastro" remove o aluno e o histórico. Alunos sem outra turma saem junto com a turma |
| `/pesquisar` | Pergunta ao Gemini com a chave do professor (`/pesquisar <pergunta>`). Único comando que gasta tokens; o uso diário fica em `ai_usage` |
| `/configurar-ia` | Passo a passo para gerar a chave no Google AI Studio; valida a chave no Google (sem gastar tokens) e a guarda criptografada |
| `/remover-chave-ia` | Apaga a chave cadastrada (com confirmação) |
| `/cancelar` | Sai do comando em andamento (o que já foi confirmado continua salvo) |
| `/ajuda` | Lista os comandos |

**Modo contínuo:** os comandos de cadastro (`/cadastrar-turma`, `/cadastrar-alunos`, `/cadastrar-aula`, `/cadastrar-falta`,
`/cadastrar-avaliacao`, `/lancar-nota`, `/editar`, `/excluir`) não terminam ao gravar: o próximo registro começa na mesma resposta, até o professor
clicar em **Cancelar** (barra acima da caixa de mensagem ou card de confirmação) ou digitar `/cancelar`. Os registros já
confirmados continuam salvos. Para ativar em um comando, defina `again` no `CommandDefinition`. Os comandos de IA não usam esse modo.

O estado do diálogo fica na tabela `command_sessions` (expira após 30 min sem resposta), então o fluxo
continua mesmo depois de recarregar a página. Para criar um comando novo: registre-o em `COMMANDS`,
escreva um `CommandDefinition` (campos com pergunta, opções e validação + `execute`) e adicione-o a
`COMMAND_DEFINITIONS` em `commands.routes.ts`.

> Instalação local, sem login: um professor por computador. O cadastro inicial (`POST /local/setup`)
> cria o professor e a escola; os comandos gravam em nome dele. A API só escuta em `127.0.0.1`,
> então só o próprio computador acessa.

## Estrutura

```
apps/api            API Fastify + TypeScript (domínio, orquestrador da IA)
apps/api/migrations Migrations SQL do banco (aplicadas automaticamente ao abrir)
apps/web            Frontend React + Vite + Tailwind
packages/shared     Schemas Zod e tipos compartilhados (contrato API ↔ web)
scripts/            Geração do executável
```

## Pré-requisitos (desenvolvimento)

- Node.js **24+**
- npm **10+** (workspaces)

## Primeiros passos

```bash
npm install
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env
npm run dev         # API em http://localhost:3333 e web em http://localhost:5173
```

Em desenvolvimento o banco fica em `apps/api/.dados-dev` (`PLANEJAI_DATA_DIR`), separado do `C:\PlanejAI` do executável.

## Chaves de IA dos professores

- Ficam na tabela `ai_credentials`, **cifradas com AES-256-GCM** (`apps/api/src/shared/secret-box.ts`), atreladas ao id do professor.
  A chave de cifragem é `CREDENTIALS_ENCRYPTION_KEY` (32 bytes em base64). No executável ela é gerada sozinha em
  `C:\PlanejAI\planejai.key`; em desenvolvimento fica no `.env` (gere com
  `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`). Sem ela, os comandos de IA ficam desabilitados.
- A chave em texto puro nunca é gravada (nem na sessão do comando), nunca volta ao frontend (só os 4 últimos caracteres)
  e vai ao Google no cabeçalho `x-goog-api-key`, nunca na URL.
- No chat, o passo da chave usa um campo oculto e o histórico do navegador guarda só `••••1234`. Mensagens comuns que
  parecem conter uma chave (`AIza…`) não são enviadas.
- O modelo é escolhido ao validar a chave: o Flash estável mais recente liberado para ela (ou `GEMINI_MODEL`, se definido).
- Trocar ou apagar a chave de cifragem invalida as chaves salvas: os professores precisam cadastrá-las de novo.

## Banco de dados

- **Motor:** [PGlite](https://pglite.dev): o Postgres compilado para WebAssembly, rodando dentro do processo da API
  e gravando numa pasta local. Extensões usadas: `pg_trgm` e `unaccent`.
- **Schema:** `apps/api/src/db/schema/` (Drizzle) é a fonte da verdade das tabelas.
- **Migrations:** ficam em `apps/api/migrations/` e são aplicadas pela própria API ao abrir o banco
  (`src/db/migrate.ts`; controle em `planejai_meta.migrations`).
  - Alterou o schema TypeScript → `npm run db:generate` gera o SQL.
  - Triggers, funções e permissões → `npm run db:migration -- --name=<nome>` cria um SQL vazio para escrever à mão.
  - Para recriar o banco de desenvolvimento, pare a API e apague a pasta `apps/api/.dados-dev`.
- **Uma conexão só:** o PGlite atende um processo por pasta e tem uma única conexão. Dentro de `withTx` use sempre o `tx`
  (usar `db` ali trava) e use `set_config(..., true)` (vale só na transação).
- **Auditoria:** alterações em notas, frequência, matrículas e alunos são gravadas em `audit_logs`
  por trigger. Escritas da API devem usar `withTx(db, { actorId, source }, fn)` para registrar o autor.
- **Readiness:** `GET /health/ready` retorna 503 enquanto o banco não responde.

## Scripts

| Comando | Descrição |
|---|---|
| `npm run dev` | API e frontend em modo desenvolvimento |
| `npm run build:exe` | Gera `release/PlanejAI.exe` |
| `npm test` | Testes unitários e de integração (banco PGlite em memória; dados fictícios só em `apps/api/test/fixtures`) |
| `npm run test:integration` | Só os testes de integração |
| `npm run typecheck` | Checagem de tipos em todos os pacotes |
| `npm run build` | Build de produção (API via tsup, web via Vite) |
| `npm run db:generate` | Gera migration a partir do schema Drizzle |

## Segurança

- Nunca versione arquivos `.env`, a pasta `C:\PlanejAI` nem `.dados-dev` (contêm dados de alunos).
- Variáveis `VITE_*` são públicas: não coloque segredos no frontend.
- Use apenas **dados fictícios** em desenvolvimento e nos testes; dados reais ficam só no computador do professor.
