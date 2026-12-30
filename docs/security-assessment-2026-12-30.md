# Parecer de segurança (rodada 1): DBML Preview

| Campo   | Valor                                                                 |
| ------- | --------------------------------------------------------------------- |
| Versão  | 1.3.0 (auditada) → **1.3.1** (correções V-01..V-05 aplicadas e reverificadas) |
| Escopo  | Revisão adversarial: parser, renderer, webview de preview, hover, export, pipeline/packaging |
| Data    | 2026-12-30 (rodada 1: achados · rodada 2: correções + retest de bypass) |
| Modelo de ameaça | A vítima abre/pré-visualiza um arquivo `.dbml` controlado pelo atacante (ou um repositório que o contém, junto de um `.erd-layout.json`). O host da extensão roda com os privilégios do usuário. |

## 1. Conclusão

A extensão tem **zero dependências de runtime** e **não usa `child_process`, `eval`, `new Function` nem faz requisições de rede** — não há RCE no host nem SSRF. A CSP do webview (`script-src 'nonce-…'`) funciona: **todas as injeções de HTML a partir do *conteúdo* do DBML** (nomes de tabela, tipos de coluna, cores de configuração, chaves de layout) **foram bloqueadas** (não executaram script).

Há, porém, **1 execução de script no webview confirmada** por um vetor que escapa à CSP: o **nome do arquivo** `.dbml` é interpolado sem escape dentro do bloco `<script nonce>`. Além dela, **2 negações de serviço (freeze) por ReDoS** e **1 escrita seguindo symlink** (sobrescrita de arquivo arbitrário ao salvar o layout). Todos são de severidade **média ou baixa** — nenhum vaza dados nem dá RCE no host — mas o V-01 e o V-03 encadeiam.

| ID   | Vulnerabilidade                                                  | Severidade | CVSS 3.1 | CWE      | Status             |
| ---- | --------------------------------------------------------------- | ---------- | -------- | -------- | ------------------ |
| V-01 | Execução de script no webview via nome de arquivo `.dbml`       | Média      | 5.4      | CWE-79   | ✅ Corrigido (1.3.1) |
| V-02 | ReDoS/O(n²) no parser (TableGroup) e no hover → freeze do editor| Média      | 5.5      | CWE-1333 | ✅ Corrigido (1.3.1) |
| V-03 | Escrita seguindo symlink ao salvar/carregar o layout            | Média      | 5.0      | CWE-59   | ✅ Corrigido (1.3.1) |
| V-04 | Mensagem do webview → `RegExp` do host sem escape (ReDoS)       | Baixa      | 3.7      | CWE-1333 | ✅ Corrigido (1.3.1) |
| V-05 | `.vsix` publica `.claude/`, `CLAUDE.md`, `docs/` e caminhos locais | Baixa   | 2.0      | CWE-200  | ✅ Corrigido (1.3.1) |

## 1a. O que resistiu ao bypass (rodada 2, build corrigido)

Reverifiquei cada correção no build corrigido (Node 18.15 piso + Node 25; XSS em Edge headless com sentinela de execução de script).

| Fix  | Tentativa de bypass                                                       | Resultado |
| ---- | ------------------------------------------------------------------------- | --------- |
| V-01 | Nome original `ev';…='.dbml`; variantes com barra invertida e com newline | Bloqueado (`pwn=0`; painel segue funcional) |
| V-01 | Reinjeções via nome de tabela / tipo de coluna / cor de setting / chave de layout | Bloqueado (CSP + escape na fonte) |
| V-02 | `TableGroup a` + 4 000 espaços (antes ~12 s); + newlines; `[` não fechado; palavra com `.` no hover (50 000) | 1–5 ms |
| V-03 | `s.erd-layout.json` → symlink para `victim.rc`, depois Salvar layout       | Alvo intacto; link substituído por arquivo real |
| V-04 | `goToTable`/`goToColumn` com `(a\|a)*!`, `(a+)+$` (antes timeout >20 s); mensagens malformadas | 0 ms; mensagens inválidas ignoradas |

**Testes de regressão:** `src/test/security.test.ts` (9 testes, `npm run test:unit`) — todos passam. O exemplo real (`ecommerce-example.dbml`) continua produzindo 26 tabelas / 39 refs / 6 grupos / 8 enums e um SVG válido sem `<script>` cru.

## 2. Findings

### V-01: Execução de script no webview via nome de arquivo `.dbml`
- **Severidade:** Média — 5.4 (`AV:L/AC:L/PR:N/UI:R/S:U/C:L/I:L/A:N`), CWE-79
- **Local:** [previewPanel.ts:145](../src/previewPanel.ts#L145) e [previewPanel.ts:425](../src/previewPanel.ts#L425)

`docName` é `path.basename(fileName, '.dbml')` e é interpolado **sem escape** dentro do script com nonce:

```js
const docName = '${docName}';
```

O caractere `'` é **válido em nomes de arquivo** no Windows, macOS e Linux. Um arquivo chamado, por exemplo, `` ev';<payload>;x='.dbml `` fecha a string JS e injeta código que **roda com o nonce** — ou seja, a CSP não o detém, porque é parte do bloco `<script nonce>` legítimo.

**Prova/reprodução:** Edge headless, arquivo com nome contendo quebra de aspas → o atributo de sentinela `x-pwn` ficou `FNEXEC` (código do atacante executou) e o resto do painel seguiu funcionando (`zoom=119%`). As injeções equivalentes vindas do *conteúdo* (nome de tabela, tipo de coluna, cor de setting, chave de layout) retornaram `pwn=0` — **bloqueadas pela CSP**.

**Impacto:** script arbitrário no webview. A rede está bloqueada pela CSP (`default-src 'none'`), então não há exfiltração direta; o Node não é acessível. Mas o script pode emitir `postMessage` para o host (`saveLayout`, `exportSvg`, `goToTable`) — encadeia com V-03 (sobrescrita de arquivo) e V-04 (ReDoS no host). Dispara ao pré-visualizar o arquivo.

**Correção sugerida:** não injetar `docName` como literal JS. Passá-lo via `data-*` em um elemento (lido com `dataset`) ou serializar com `JSON.stringify(docName)`. Aplicar escape também a todos os valores interpolados no HTML/SVG (defesa em profundidade, já que a CSP é a última linha).

### V-02: ReDoS / O(n²) no parser e no hover → freeze do editor
- **Severidade:** Média — 5.5 (`AV:L/AC:L/PR:N/UI:R/S:U/C:N/I:N/A:H`), CWE-1333
- **Local:** [parser.ts:645](../src/parser.ts#L645) (`extractTableGroups`) e [extension.ts:86](../src/extension.ts#L86) (hover `tableRegex`)

Os dois regex têm várias construções opcionais seguidas de `\s*` antes de um `\{` obrigatório, p.ex.:

```
TableGroup\s+(\w+)\s*(?:\/\/[^\n]*)?\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}
```

Quando o texto tem `TableGroup a` (ou `Table a`, no hover) seguido de uma longa sequência de espaços **sem** o `{`, o motor faz backtracking catastrófico.

**Prova/reprodução** (processos isolados; Node 18.15 = piso do VS Code 1.85, e Node 25):

| Entrada                         | 2 000 chars | 4 000 chars |
| ------------------------------- | ----------- | ----------- |
| `TableGroup a` + espaços (parser) | ~2,0 s    | **~12 s**   |
| `Table a` + espaços (hover)     | ~2,0 s      | — (cresce igual) |

**Impacto:** o parser roda ao abrir o preview e no "Refresh"; o hover roda a cada vez que o usuário passa o mouse sobre a palavra. Qualquer um congela a thread do host por segundos. `A:H`, mas segue **médio** por exigir interação e escopo inalterado.

**Correção sugerida:** reescrever os padrões para âncoras/limites determinísticos (sem múltiplos opcionais adjacentes com `\s*`), ou limitar a janela de look-ahead a um tamanho constante. Teste de regressão: 20 000 linhas do padrão patológico em bem menos que o tempo atual.

### V-03: Escrita seguindo symlink ao salvar/carregar o layout
- **Severidade:** Média — 5.0 (`AV:L/AC:L/PR:N/UI:R/S:U/C:N/I:H/A:N`), CWE-59 (link following)
- **Local:** [previewPanel.ts:65](../src/previewPanel.ts#L65) (`_saveLayout`) e [previewPanel.ts:54](../src/previewPanel.ts#L54) (`_loadSavedLayout`)

O caminho do layout é o do documento com a extensão trocada (`foo.dbml` → `foo.erd-layout.json`). Não há verificação de symlink antes de `fs.writeFileSync`/`fs.readFileSync`.

**Prova/reprodução:** criei `s.erd-layout.json` como symlink para `victim.rc`; ao abrir `s.dbml` e salvar o layout (botão Save / Ctrl+S), o conteúdo de `victim.rc` foi **sobrescrito** pelo JSON do layout.

**Impacto:** um repositório malicioso que inclua `diagram.dbml` + um symlink `diagram.erd-layout.json` apontando para um arquivo sensível (p.ex. `.git/config`, um script de build) faz a extensão **sobrescrever/corromper esse arquivo** quando a vítima mover uma tabela e salvar. Conteúdo é JSON (chaves limitadas a nomes de tabela), então é mais corrupção/integridade que injeção de conteúdo controlado — ainda assim perda de dados fora da intenção do usuário. Encadeia com V-01 (o script pode disparar `saveLayout`).

**Correção sugerida:** antes de escrever, resolver o realpath do ancestral existente e checar que o destino está dentro do workspace/pasta do documento; se o alvo existir e for symlink, remover o link e escrever um arquivo real (ver `fix-patterns.md → realPath`). Fazer o mesmo no load.

### V-04: Mensagem do webview vira `RegExp` do host sem escape
- **Severidade:** Baixa — 3.7 (`AV:L/AC:L/PR:N/UI:R/S:U/C:N/I:N/A:L`), CWE-1333
- **Local:** [previewPanel.ts:95](../src/previewPanel.ts#L95) (`_goToTableInEditor`) e [previewPanel.ts:107](../src/previewPanel.ts#L107) (`_goToColumnInEditor`)

`message.tableName`/`columnName`/`schema` são interpolados direto em `new RegExp(...)` sem escape nem validação.

**Prova/reprodução:** `goToTable` com `tableName = '(a|a)*!'` → 1,6 s com 24 caracteres, **timeout (>20 s)** com 28.

**Impacto:** sozinho, não é alcançável (os nomes vindos do SVG são `\w+`); torna-se explorável **encadeado ao V-01**, onde o script injetado controla o `postMessage`. Também é boa higiene validar toda mensagem do webview.

**Correção sugerida:** escapar os valores antes do `RegExp` (ou buscar por string literal) e validar `message` em cada handler de `onDidReceiveMessage`.

### V-05: O `.vsix` publica arquivos de desenvolvimento e caminhos locais
- **Severidade:** Baixa — 2.0 (`AV:L/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N`), CWE-200
- **Local:** [.vscodeignore](../.vscodeignore)

O pacote `dbml-preview-1.3.0.vsix` inclui `.claude/settings.json`, `.claude/settings.local.json`, `.claude/commands/expert.md`, `CLAUDE.md`, `docs/` e marcadores vazios (`dbml-preview@1.1.0`, `npm`, `vsce`). O `settings.local.json` expõe **caminhos locais do desenvolvedor** (`/mnt/c/Users/jeffe/...`) e o fluxo de trabalho interno.

**Impacto:** divulgação menor de informação e aumento do pacote; não afeta usuários em runtime.

**Correção sugerida:** adicionar ao `.vscodeignore`: `.claude/**`, `CLAUDE.md`, `docs/**`, `.remember/**`, `*.vsix`, `dbml-preview@*`, `npm`, `vsce`, `**/*.Zone.Identifier`. A linha `!node_modules/@dbml/core/**` é inócua (não há `node_modules` nem dependências), pode sair.

## 3. O que resistiu (defesas confirmadas)

| Defesa                                              | Tentativa                                                            | Resultado |
| --------------------------------------------------- | ------------------------------------------------------------------- | --------- |
| CSP `script-src 'nonce-…'`                          | `<script>` e `onerror=` injetados via **nome de tabela**            | Bloqueado (`pwn=0`) |
| CSP `script-src 'nonce-…'`                          | Breakout de `</text>` + `<script>` via **tipo de coluna** no SVG    | Bloqueado |
| CSP `script-src 'nonce-…'`                          | `</style><script>` via **cor** em `.vscode/settings.json`           | Bloqueado |
| CSP `script-src 'nonce-…'`                          | `</script><script>` via **chave** de `.erd-layout.json`             | Bloqueado |
| CSP `default-src 'none'` (sem `img-src`/`connect-src`) | Carregar imagem remota / exfiltrar do webview                    | Bloqueado (sem SSRF via preview) |
| Export via `showSaveDialog`                          | Path traversal no destino do SVG                                   | Usuário escolhe o caminho; sem escape silencioso |

Também confirmado seguro: **nenhum** `child_process`/`eval`/`new Function`/`fetch`/`http` no `src/`; **`npm audit --omit=dev` = 0 vulnerabilidades** (zero deps de runtime).

## 4. Conhecido / adiado

- **Dependências de desenvolvimento:** `npm audit` completo mostra 27 achados (brace-expansion, semver, linkify-it, domutils etc.) no ferramental (`vsce`, `eslint`). **Não são embarcados** no `.vsix` — informativo, não é risco ao usuário.
- **Pipeline CI/CD:** não existe `.github/workflows`. Sem superfície de supply-chain de Actions hoje; ao adicionar publicação automatizada, aplicar `pipeline-hardening.md` (permissões mínimas, pin por SHA, job de publish com environment aprovado).
- **DNS rebinding / afins:** N/A (a extensão não faz rede).

## 5. Recomendação

| Prioridade | Ação                                                        | Itens          |
| ---------- | ----------------------------------------------------------- | -------------- |
| 1          | Corrigir a execução de script e os freezes                  | V-01, V-02     |
| 2          | Corrigir a escrita por symlink e a validação de mensagens   | V-03, V-04     |
| 3          | Limpar o empacotamento antes do próximo publish             | V-05           |

Cada correção deve vir com um teste de regressão; recomendo extrair a lógica pura (escape de `docName`, checagem de symlink/realpath, padrões de regex) para um módulo sem `vscode` em `src/core/…`, tornando-a testável em unidade.
