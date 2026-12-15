# Validação do fluxo NFS-e — Fases 0–3 executadas + Fase 4 (roteiro do dono)

> **Documento histórico.** Registro de 02/12/2026, na branch `nfse_emissor`. A
> emissão de NFS-e foi descontinuada ([ADR 0019](adr/0019-nfse-somente-coleta.md))
> e este relatório não descreve o produto atual. Para a coleta vigente, consulte
> [NFSE_PADRAO_ATUAL.md](NFSE_PADRAO_ATUAL.md) e
> [tests/e2e/nfse-coleta-visual.spec.ts](../tests/e2e/nfse-coleta-visual.spec.ts).
>
> **Links desatualizados:** `scripts/nfse/validate-real-connection.ts` e
> `tests/e2e/nfse-emissor-visual.spec.ts` não existem mais no repositório; as
> capturas em `docs/evidencias/nfse-fluxo/` permanecem.

> Branch `nfse_emissor`. Escopo: validação executável da conexão real
> (Fases 0–3 do plano em `docs/INTEGRACAO_PORTAL_NACIONAL.md` +
> `docs/NFSE_F0_MTLS_SPIKE.md`). Nenhum código de produção foi alterado —
> só leitura; os únicos arquivos novos estão listados em §5.
> A Fase 4 (fumaça em homologação) roda **na máquina do dono** — §4 é o
> roteiro + checklist, sem execução aqui.

## 1. Como rodar

```powershell
# Painel em etapas (exit 0 = tudo PASS; --json para saída anexável)
npx tsx scripts/nfse/validate-real-connection.ts
npx tsx scripts/nfse/validate-real-connection.ts --json

# Visuais do fluxo do emissor (requer renderer em http://localhost:3002)
npm run dev:renderer
npx playwright test tests/e2e/nfse-emissor-visual.spec.ts --reporter=list
# Screenshots em docs/evidencias/nfse-fluxo/
```

Pré-requisitos dos visuais: `npm run build` já executado ao menos uma vez
(`playwright.config.ts` exige `out/` + `dist-electron/` no globalSetup) e
Chromium do Playwright instalado. O spec usa Chromium puro (sem Electron):
`window.aurumBitPortal` é stubado via `addInitScript` com dados fictícios
somente-leitura — nenhuma emissão é disparada.

## 2. Matriz de resultados (execução em 02/12/2026, nesta máquina)

### Script `scripts/nfse/validate-real-connection.ts` — 5/5 PASS

| Etapa | Resultado | Evidência |
|---|---|---|
| (a) adapter sem `fetchImpl` em homologação | PASS | `status=201 protocolo=SIM-PROT-90960F349066 simulado=true url=https://sefin.producaorestrita.nfse.gov.br/SefinNacional/dps deterministico=true sem-I/O` |
| (b) adapter sem `fetchImpl` em produção | PASS | `POST+GET abortados code=UNAVAILABLE antes de I/O (nenhuma URL tocada)` |
| (c) mock mTLS local + `createMtlsFetch` de produção (PFX de teste gerado na hora) | PASS | `status=201 protocolo=VALID-PROT-000001 simulado=ausente mTLS=validado(CN=nfse-test-client) chamadas=1` |
| (d) xml-dsig round-trip + teste negativo | PASS | `round-trip valid=true rsa-sha256/exc-c14n thumb=2d62b0… negativos=6/6 rejeitados` |
| (e) `emitir()` do emission-service contra `:memory:` | PASS | `nota situacao=homologada dpsId=DPS000010000000001 idempotente=true snapshot(leiaute/xmlSha256/thumbprint/mandatoId/idempotencyKey)=ok` |

Notas de implementação:

- (c) usa o `SefinNacionalAdapter` real com `baseUrlOverride` apontando para
  o mock + `createMtlsFetch` de produção num subprocesso com
  `NODE_EXTRA_CA_CERTS` (mesmo padrão de `tests/unit/nfse-mtls-transport.test.ts`,
  pois o transporte de produção só confia nas CAs do sistema). O PFX é gerado
  por execução (`createClientPfx`) com senha aleatória; nenhuma senha/PFX
  aparece em stdout/stderr (verificado por asserção).
- (e) seguiu o padrão de `tests/unit/nfse-emissao-e2e.test.ts` (cliente,
  certificado, mandato `RFB-NFSe`, perfil+versão, `dhEmi` dinâmico −1h,
  `filesRoot` ausente = sem acervo em disco). Segunda chamada com a mesma
  `idempotencyKey` retorna o mesmo `dpsId` sem novo job; snapshot contém
  `leiauteVersion/xmlSha256/thumbprint/mandatoId/idempotencyKey`.

### Visuais `tests/e2e/nfse-emissor-visual.spec.ts` — 1/1 PASS (11,1 s)

| Passo | Screenshot | Checagens |
|---|---|---|
| `/nfse` — empresas emissoras | `01-nfse-empresas.png` | heading + card demo, sem pageerror, sem overflow-x |
| `/nfse/painel?clientId=cli-demo` — visão geral | `02-painel-overview.png` | heading da empresa, idem |
| aba Tomadores | `03-painel-tomadores.png` | linha demo visível, idem |
| dialog Novo tomador (painel) | `04-dialog-tomador.png` | `role=dialog` visível/estável, idem |
| aba Perfis | `05-painel-perfis.png` | idem |
| dialog Novo perfil (painel) | `06-dialog-perfil.png` | idem |
| `/nfse/emitir?clientId=cli-demo` — formulário 4 passos | `07-emitir-form.png` | botões Novo tomador/perfil habilitados, idem |
| dialog Novo tomador (emitir) | `08-emitir-dialog-tomador.png` | idem |
| dialog Novo perfil (emitir) | `09-emitir-dialog-perfil.png` | idem |

Achado durante a execução (corrigido no próprio spec): o `EventBridge` de
`src/components/providers.tsx` exige `api.events.*`; o stub inicial não o
tinha e a árvore quebrava (`onSessionsChanged` undefined). O stub agora expõe
as 12 inscrições como no-ops — documentado aqui porque qualquer futuro teste
fora do Electron vai tropeçar no mesmo ponto.

## 3. Gates nos arquivos novos

- `npm run typecheck`: **0 erros** nos arquivos criados (a saída geral ainda
  contém erros pré-existentes em `electron/main/pdf/cms.ts`,
  `electron/main/pdf/timestamp.ts` e `tests/helpers/mtls-mock-server.ts` —
  nenhum tocado por este trabalho).
- `prettier --write` aplicado nos dois arquivos de código; spec visual
  conforme.
- Script executado 2× (humano + `--json`): 5/5 PASS nas duas.

## 4. Fase 4 — roteiro do dono (fumaça em homologação, NÃO executada aqui)

Pré-requisitos: **PFX de TESTE** (nunca produção, nunca certificado real de
cliente) com acesso à produção restrita da SEFIN, nesta máquina com rede
liberada para `sefin.producaorestrita.nfse.gov.br`.

```powershell
$env:NFSE_PROBE_PFX_PATH="C:\caminho\teste.pfx"
$env:NFSE_PROBE_PFX_PASSWORD="senha-do-teste"
npx tsx scripts/spike/nfse-mtls-probe.ts --json
```

Checklist de execução:

1. [ ] Confirmar que o PFX é de TESTE (cadeia ICP-Brasil de homologação).
2. [ ] Rodar o probe com `--json` e guardar a saída num arquivo local
   (fora do repo ou em `docs/evidencias/` sem segredos).
3. [ ] Anotar: **URL chamada, horário (ISO), HTTP retornado, protocolo/chave
   (se houver), duração**. Qualquer HTTP (200/400/404/…) = handshake mTLS
   passou; erro de rede/TLS/timeout (exit 1) = handshake NÃO passou
   (verificar PFX/senha, validade, relógio, firewall/proxy).
4. [ ] Anexar a saída `--json` ao relatório de homologação.
5. [ ] Limpar as variáveis de ambiente da sessão
   (`Remove-Item Env:\NFSE_PROBE_PFX_PASSWORD`).

O que NUNCA colar em logs/issues/relatórios:

- Senha do PFX, conteúdo do `.pfx`/`.p12`, caminho local da credencial.
- Thumbprints de certificados REAIS, `signedXml` com dados de contribuinte,
  chave de acesso real (só o hash, se preciso correlacionar).

## 5. Arquivos criados (nada commitado, por decisão do orquestrador)

- `scripts/nfse/validate-real-connection.ts` — painel Fases 0–3.
- `tests/e2e/nfse-emissor-visual.spec.ts` — fluxo visual do emissor.
- `docs/evidencias/nfse-fluxo/01…09-*.png` — 9 screenshots.
- `docs/NFSE_VALIDACAO_FLUXO.md` — este relatório.

## 6. Pendências

- **Fase 4**: fumaça em homologação na máquina do dono (§4 acima).
- Typecheck geral: erros pré-existentes em `electron/main/pdf/{cms,timestamp}.ts`
  e `tests/helpers/mtls-mock-server.ts` (fora do escopo; reportados, não
  introduzidos aqui).
- Gaps já conhecidos do spike (`docs/NFSE_F0_MTLS_SPIKE.md` §4: cancelar/
  eventos/consultas sem `certificateId`, `reemitir` só com `noteId`,
  `status-worker` sem `vault`, XMLDSig real pendente de homologação)
  permanecem válidos — nada aqui os improvisa.
