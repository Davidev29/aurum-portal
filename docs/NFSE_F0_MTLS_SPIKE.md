# Spike F0 — Transporte mTLS real da NFS-e (SEFIN)

> **Documento histórico.** Registra o estado em 2 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o transporte mTLS segue em
> uso na coleta NFS-e e no módulo DF-e. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o
> presente.

> Fase 0+2 do plano de integração (`docs/INTEGRACAO_PORTAL_NACIONAL.md` §0).
> Prova de handshake TLS mútuo + fiação do transporte real atrás de flag.
> Estado: homologação simulada continua o default; nada muda sem opt-in.

## 1. O que foi implementado

| Peça | Arquivo | Efeito |
|---|---|---|
| Transporte mTLS | `electron/main/nfse/infrastructure/mtls-transport.ts` | `createMtlsFetch({ pfx, passphrase, timeoutMs? })` → `fetch` com `https.Agent` mTLS (`rejectUnauthorized: true`, mínimo TLS 1.2, pool de 5 sockets). Nunca loga pfx/senha. |
| Probe descartável | `scripts/spike/nfse-mtls-probe.ts` | GET em `…/SefinNacional/dps/DPS_INEXISTENTE` com o PFX de env vars. |
| Resolução via cofre | `sefin-adapter.ts` → `resolveRealTransportFetch()` | Abre o PFX com `VaultService.openPfx/openPfxPassword` + `getCertificateRow`; retorna `undefined` (simulado/fail-closed a montante) em qualquer falta. |
| Override de base | `sefin-adapter.ts` → 3º parâmetro `options?: { baseUrlOverride?: string }` | Sem override, comportamento idêntico ao atual. |
| Flag | `nfseRealTransportEnabled` (default `false`) | `shared/settings.ts` (default + schema + coerção), `shared/types.ts` (interface), `shared/contracts.ts` (update parcial). |
| Emissão real | `emission-service.ts` (`emitir`) | Usa mTLS quando a flag está ligada (`input.certificateId` + lease já detido). |
| IPCs auxiliares | `handlers.ts` (`homologGateway`) | Consultam a flag; seguem simulados (gap §4). |
| Worker | `status-worker.ts` | Aceita `vault` + `certificateId` opcionais; default simulado (gap §4). |

## 2. Como rodar o spike

Pré-requisitos: um **PFX de TESTE** (nunca produção, nunca certificado real de
cliente) com acesso à produção restrita da SEFIN.

```powershell
$env:NFSE_PROBE_PFX_PATH="C:\caminho\teste.pfx"
$env:NFSE_PROBE_PFX_PASSWORD="senha-do-teste"
npx tsx scripts/spike/nfse-mtls-probe.ts
# saída JSON (para anexar ao relatório):
npx tsx scripts/spike/nfse-mtls-probe.ts --json
```

## 3. Como interpretar

- **Qualquer HTTP (200/400/404/…) = TLS mútuo passou.** O portal recebeu o
  handshake, apresentou a cadeia e aceitou o certificado de cliente; o status
  HTTP é só a resposta da aplicação (404 esperado para `DPS_INEXISTENTE`).
- **Erro de rede/TLS/timeout (exit 1) = handshake NÃO passou.** Verifique:
  PFX/senha, validade do certificado, cadeia ICP-Brasil, relógio da máquina,
  firewall/proxy, e se a URL é a da produção restrita.
- A saída imprime URL, horário (ISO), status HTTP e o **sha256 do arquivo
  PFX** (correlação local — identifica qual credencial foi usada, não é
  segredo do portal).

## 4. Gaps conhecidos (não improvisados)

1. **`nfse:cancelar`, `nfse:registrarEvento`, `nfse:consultarDps`,
   `nfse:verificarStatus`** — os IPCs não recebem `certificateId` (contrato
   sem o campo, UI não envia). Resolver certificado via `chaveAcesso → nota →
   cliente` exigiria política de escolha do certificado (mandato) — fora do
   escopo do spike. Seguem simulados; o ponto de injeção (`homologGateway`)
   já consulta a flag.
2. **`reemitir`** — recebe só `noteId`; mesmo motivo acima. Segue simulado.
3. **`status-worker`** — polling multi-cliente sem certificado por nota; a
   fiação em `electron/main/index.ts` (fora do escopo) não passa `vault` /
   `certificateId`, então o worker segue simulado. Falta definir: resolução
   de certificado por nota (cliente → mandato → PFX) + respeito ao limite de
   **15 sessões simultâneas por contribuinte** (fila/reserva de certificado,
   não concorrência livre).
4. **Assinatura XMLDSig real** (`vault-signer.ts`, intocado neste spike)
   continua simulada em homologação — transporte real ≠ documento válido.

## 5. O que NUNCA commitar

- Arquivos `.pfx` / `.p12` (nem de teste).
- Senhas de PFX (código, log, teste, `.env` commitado, histórico do shell).
- Caminhos locais de credenciais e thumbprints de certificados reais.
- O probe lê **só** de variáveis de ambiente — se a senha vazar para o
  `git`, troque a credencial e reescreva o histórico.

## 6. Trava dupla de produção — Fase 5 (sem go-live)

`ambiente === 'producao'` exige AMBAS as flags ligadas
(`nfseRealTransportEnabled` + `nfseProductionEnabled`, default `false` em
`shared/settings.ts`) + certificado/mandato; caso contrário `emitir()` aborta
com `FORBIDDEN` antes de qualquer I/O e o `status-worker` pula o ciclo sem
I/O. `homologGateway` (cancelar/eventos/consultas) e `reemitir()` seguem
fixos em `homologacao` — produção inalcançável por engano por esses caminhos.

**Rollback de 1 linha:** voltar qualquer uma das flags para `false`
(`nfseProductionEnabled: false` em `shared/settings.ts`) rearma o fail-closed.

## 7. Próximos passos (fora deste spike)
1. Rodar o probe e anexar a saída `--json` ao relatório.
2. Definir a política de escolha de certificado por cliente/mandato para os
   gaps do §4.
3. Reserva/fila de certificado (limite de 15 sessões) antes de qualquer uso
   concorrente.
4. Assinatura XMLDSig real + homologação funcional no portal.
5. Só então avaliar produção (fail-closed em 4 travas permanece).
