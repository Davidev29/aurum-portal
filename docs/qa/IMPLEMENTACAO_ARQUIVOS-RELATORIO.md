# Relatório de QA — Implantação do Módulo de Arquivos e Automação Documental

> **Documento histórico.** Registra a avaliação de 28 de novembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte
> [Testes e Qualidade](../../knowledge/testes-qualidade.md) para o presente.

**Data:** 28/nov/2026 · **Agente:** A5 (QA final, fixtures, stress/E2E e documentação) · **Projeto:** AurumBit Portal 0.1.0

> Escopo respeitado: A5 não editou `shared/**`, `electron/**` ou `src/**`. As decisões do dono (mandato em tabela, retenção 90d/5a, módulo ligado por padrão, auto-protocol por par) foram implementadas por A1/A3/A4; A5 apenas validou, corrigiu specs/configuração de teste e documentou. Nenhuma alteração de produção foi feita para esconder falha.

---

## 1. `run_id` (evidence anchor — reancorado após decisões do dono)

| Campo | Valor |
| --- | --- |
| `head` | `daec442fac1716f9cc00db75e0713c317b81544f` |
| `diff_hash` (combinado) | `f11e6ba1e2b160cb84deb7e70d28e957ae9d86a1` |
| `tracked_diff_hash` | `b055a287780dbe9f9a83c6f571a33a00e207d4e5` |
| `untracked_manifest_hash` | `94174454d59e5972c31d090db71e1cedadd686ae` (437 arquivos) |
| `data` | 2026-11-28 |
| `comandos` | `npm run verify` · `npm run test:stress` · `npm run test:e2e` · `npx playwright test tests/e2e/files-flows.spec.ts --reporter=line` · `npx playwright test tests/e2e/files-mandate-retention.spec.ts --reporter=line` · `npx playwright test tests/e2e/aurumbit-portal.spec.ts -g "inicializa|abre sessao" --reporter=line` · `npx eslint media --quiet` |
| `contagens` | verify **verde** · typecheck limpo · ESLint 0 erros (125 warnings pré-existentes) · Prettier 0 avisos · **937/937** testes (85 arquivos) · **19/19** stress (4 arquivos) · **17 passed / 1 skipped** E2E completo · **5/5** fluxos de arquivos · **3/3** mandato/retenção |

**Metodologia do hash:** `tracked_diff_hash = git diff HEAD --binary | git hash-object --stdin`; `untracked_manifest_hash = (para cada caminho de git ls-files --others --exclude-standard, ordenado, "caminho <hash-object>") | git hash-object --stdin`; `diff_hash = sha1-git("$head\n$tracked_diff_hash\n$untracked_manifest_hash")`. O próprio relatório é **excluído** para evitar autorreferência. Calculado após a última alteração de código/documentação e antes da escrita deste arquivo.

---

## 2. Veredito por gate

| Gate | Comando exato | Resultado | Veredito |
| --- | --- | --- | --- |
| Verificação completa | `npm run verify` | typecheck + lint + format + **937/937** (85 arquivos, 33,94 s) | **PASS** |
| Tipos | `npm run typecheck` | `tsc --noEmit` renderer + electron sem saída | **PASS** |
| Lint | `npm run lint` | 0 erros; 125 warnings `no-explicit-any`/hooks pré-existentes | **PASS** |
| Lint de mídia | `npx eslint media --quiet` | 0 erros (antes: 53 `no-undef`/unused) | **PASS** |
| Formato | `npm run format:check` | "All matched files use Prettier code style!" | **PASS** |
| Unitários/integração | `npm test` | **937/937**, 85 arquivos | **PASS** |
| Stress | `npm run test:stress` | **19/19**, 4 arquivos, 18,86 s, `maxWorkers:1` | **PASS** |
| Build | `npm run build` (via `test:e2e`) | Next 16.4.6 (13 páginas, `/arquivos`) + tsup 5 entradas | **PASS** |
| E2E — fluxos de arquivos | `npx playwright test tests/e2e/files-flows.spec.ts --reporter=line` | **5/5** | **PASS** |
| E2E — mandato/retenção | `npx playwright test tests/e2e/files-mandate-retention.spec.ts --reporter=line` | **3/3** | **PASS** |
| E2E — spec corrigida | `npx playwright test tests/e2e/aurumbit-portal.spec.ts -g "inicializa|abre sessao" --reporter=line` | **2/2** | **PASS** |
| E2E — suíte completa | `npm run test:e2e` | **17 passed / 1 skipped**, 1,4 min, 0 falhas | **PASS** |

**Veredito final A5: PASS em todos os gates executados.** O único item ignorado é o teste `autopilot (build de teste)` de `wizard-negative.spec.ts`, marked `skip` no próprio spec antes desta entrega (não é falha nem foi habilitado por A5).

---

## 3. Correções realizadas por A5 nesta rodada final

| Arquivo | Correção | Causa raiz |
| --- | --- | --- |
| `eslint.config.mjs` | override `media/**/*.mjs` com `globals.browser` + `globals.node` | `.mjs` de Remotion usam `document`, `window`, `Image`, `innerWidth/Height` e `console` sem globals declarados. |
| `media/**/*.mjs` (13 arquivos) | remoção de código morto (`eyebrow`, `widths`, `i`, `p`, `dur`, `ep`, `lock`, import `progress`) + Prettier | variáveis nunca usadas; nenhuma lógica de vídeo alterada. |
| `.prettierignore` | 3 linhas para HTML/JSON de mídia | artefatos versionados do usuário não devem ser reformatados; os `.mjs` de mídia **são** formatados. |
| `tests/e2e/aurumbit-portal.spec.ts` | trocar tipo do formulário para PF e usar rótulos; `getByText(..., {exact:true}).first()` | `ClientForm` nasce como PJ, então CPF de 11 dígitos mantinha `Cadastrar cliente` desabilitado; o nome do cliente aparecia em 2 elementos. |
| `tests/e2e/files-mandate-retention.spec.ts` | 3 testes habilitados; mandato criado via `api.mandates.upsert` (tabela), não via env; nomes de departamento por cliente; competência informada na conferência; abertura do painel pela modal do dia | Env var só vale em dev (`NODE_ENV !== 'production'`); sem template não há competência extraída; departamento com nome fixo colidia no 2º `seedPair`. |
| `tests/e2e/files-flows.spec.ts` | helper `seedMandate()` usa `mandates.upsert`/`setAutoProtocol` por par | com a nova fonte primária em tabela, o env de mandato não habilita mais protocolo direto na build de produção. |
| Documentação (8 arquivos) | decisões do dono, contagens ancoradas, limitação da cadeia | ver §5. |

---

## 4. Evidências por decisão do dono

1. **Módulo ligado por padrão** — `seedApi` dos E2E não precisa mais ligar a flag; teste "flag desligada" desativa e confirma que o item de menu desaparece após reiniciar o renderer (`files-flows.spec.ts` 5/5).
2. **Mandato em tabela** — `api.mandates.upsert` cria mandato ativo; sem ele, `obligations.documents` classifica em "Atenção" e `MANDATE_REQUIRED` é observado no E2E de mandato; com ele + toggle por par, o documento vira "Pronto" e protocola em 1 clique (`files-mandate-retention.spec.ts` 1/3).
3. **Auto-protocol por par com fallback global** — `setAutoProtocol({pairA, enabled:false})` produz `false` para A e `null` para B (sem config própria), provando herança/fallback (`files-mandate-retention.spec.ts` 2/3).
4. **Retenção 90d/5a e purga auditada** — `files:purgePreview` e `files:purge` executados via IPC; plano com `keep`, contagens e UI de Configurações → Arquivos e retenção (prévia, "Persistir por 5 anos") verificadas (`files-mandate-retention.spec.ts` 3/3). O agendamento diário para no `before-quit` (implementação A3; não instrumentada em E2E — ver NOT ASSESSED).
5. **Guardrails e nomenclatura** — 89/90/91, protocolo ausente/conflitante, `MANDATE_REQUIRED`, lógico `->` vs. físico ` - ` com sufixo ` (2)`, zero sentinels em `audit_events.metadata_json` e isolamento A/B: cobertos pelos 937 testes e pelos 5 fluxos de arquivos.

### Fixtures e stress

- `manifest.json` versiona 10 fixtures com SHA-256, origem e data; `oversized.bin` permanece não versionado (`Buffer.alloc`).
- Métricas do módulo no stress: `files.replication` 20 clientes/19 criados/1 falha no 7º/rerun 0; `files.jobs.p95` 300 jobs, p95 0,4 ms; `files.watcher.dedupe` 200 eventos → 1 job/1 auditoria; `files.jobs.lease` 2 jobs, exclusivo, 1 reconquistado.

---

## 5. Documentação atualizada

- `docs/SECURITY.md`: módulo ligado por padrão, mandato em tabela, env só dev, auto-protocol por par, purga auditada, limites e cadeia.
- `docs/PRIVACY.md`: inventário ampliado (mandato/consentimento/parâmetros de retenção) e prazos 90d/1825d com purga automática/manual; distinção da auditoria geral (sem purga).
- `docs/USER_GUIDE.md`: configurar mandato no painel, toggle "Protocolar direto", prévia/execução da purga.
- `docs/SUPPORT.md`: `MANDATE_REQUIRED` (tabela, env só dev) e `file.purged`/`files:purge` com passos acionáveis.
- `docs/TERMS.md`: guardrails com mandato em tabela e retenção técnica sujeita a parecer.
- `README.md`: recursos, menu, contagens 937/937, verify verde e E2E 17/1.
- `docs/adr/0009`: decisões do dono registradas; pendência jurídica agora tem implementação técnica, mas continua sujeita a parecer.
- Este relatório: `run_id` reancorado e vereditos reais.

---

## 6. NOT ASSESSED (nenhum PASS sem execução)

| Item | Motivo exato |
| --- | --- |
| Parecer jurídico/ACG sobre retenção, sigilo fiscal, mandato e valor probatório por portal | Decisão externa; a implementação técnica existe, mas não substitui parecer. |
| Portais governamentais reais (13) e download de recibo real | Nenhum serviço externo utilizado. |
| mTLS em portal real | `cert-inject.spec.ts` usa apenas servidor mTLS local. |
| TSA real | Somente mock (`tests/helpers/tsa-mock.ts`). |
| OCR real (`AURUMBIT_OCR_REAL`) | Variável não definida; extração provada com adapter fake e pdfjs sobre fixtures de texto. |
| PDF com senha de usuário **real** | Fixture `encrypted-user-pass.pdf` é marcador sintético `/Encrypt`; sem `qpdf/pdftk/mutool/openssl` no ambiente. |
| Instalador NSIS / electron-updater em campo | Somente `npm run build` foi executado. |
| Agendamento de purga disparando após 24 h e o `before-quit` em execução real | O plano puro e os canais manuais foram executados; o disparo diário não foi esperado em E2E. |
| Concorrência real de processo | Stress `maxWorkers:1`, Playwright `workers:1`. |
| ACL do Windows e junções reais | Validação com fakes/`:memory:`; nenhuma alteração de ACL nem `mklink /J`. |
| WORM / auditoria à prova de adulteração | A cadeia só detecta; não há object lock externo. |
| Texto "Módulo desligado." na tela ao desativar a flag | Cache `useSettings` (`staleTime:60s`) impede remontar sem reiniciar; a negação dos canais e a ocultação do menu após reinício foram provadas. |

### Limitação da cadeia de auditoria (comunicada por A1)

Eventos anteriores à v12 são contados em `legacyCount`, sem gerar issue. Consequentemente, **a remoção da última linha da cadeia não é distinguível de um evento legado**; qualquer outra remoção, alteração de hash, reordenação ou duplicata em eventos encadeados é detectada. Nenhum código de A1 foi alterado por A5.

---

## 7. Pendências

1. Obter parecer jurídico/ACG (retenção, mandato, sigilo fiscal, valor probatório) e definir redação de "comprovante" no material promocional.
2. Rodar `dist:dir`/NSIS, validar portais reais e OCR com recibos anonimizados antes de distribuição.
3. Reancorar este `run_id` se qualquer arquivo de produção mudar após este relatório.
