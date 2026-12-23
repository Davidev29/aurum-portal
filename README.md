<div align="center">

<img src="public/Logomarca%20da%20empresa.png" alt="AurumBit Portal" width="220" />

# AurumBit Portal

**O cofre do escritório para operar portais públicos sem trocar de certificado a cada cinco minutos.**

Clientes, senhas, certificados A1 e sessões isoladas — tudo no mesmo lugar, tudo local, nada saindo da máquina.

[![CI](https://github.com/Davidev29/aurum-portal/actions/workflows/ci.yml/badge.svg)](https://github.com/Davidev29/aurum-portal/actions)
[![Node](https://img.shields.io/badge/Node-%E2%89%A522-339933?style=flat-square&logo=node.js&logoColor=white)](#requisitos)
[![Plataforma](https://img.shields.io/badge/Windows%2010%2F11%20x64-1a1a1a?style=flat-square&logo=windows)](#requisitos)
[![Stack](https://img.shields.io/badge/Electron%20%C2%B7%20Next.js%20%C2%B7%20React-1a1a1a?style=flat-square)](#como-é-feito-por-dentro)

[Começar agora](#comece-em-5-minutos) · [O que ele resolve](#por-que-ele-existe) · [Recursos](#o-que-você-encontra-aqui-dentro) · [NFS-e](#nfs-e--coleta-de-documentos-fiscais) · [Segurança](#segurança-sem-juridiquês) · [Testes](#testes-e-qualidade) · [Documentação](#onde-ler-mais)

</div>

---

## Por que ele existe

Quem trabalha com contabilidade, fiscal ou advocacia conhece a rotina: abrir o e-CAC do cliente A com o certificado certo, depois o FGTS do cliente B, depois a prefeitura do cliente C — cada um com login, senha, certificado e prazo diferentes. No meio disso, um certificado vence, uma senha se perde, um prazo estoura.

O AurumBit Portal nasceu para tirar esse atrito do dia a dia. Você cadastra o cliente uma vez, vincula o certificado e a credencial dele, e a partir daí **abre o portal certo, com a identidade certa, numa janela isolada das outras**. Sem misturar sessão, sem adivinhar qual certificado o navegador vai oferecer.

> **Em uma frase:** um aplicativo desktop, local e sem nuvem, que organiza quem são seus clientes, guarda os segredos deles com criptografia e abre portais públicos em sessões separadas por cliente e certificado.

**Para quem é:** escritórios de contabilidade, departamentos fiscais e advocacias que operam dezenas de portais por dia.

E quando o trabalho é fiscal, o cofre também vira acervo: **NF-e** e **NFC-e** (com CT-e, MDF-e e eventos) são coletadas nos webservices nacionais, e **NFS-e** no ADN Contribuintes — cada documento no lugar certo, por cliente, competência e entrada ou saída. Na saída, as chaves vêm do SIGA (SEFAZ-CE) e o XML do Portal SVRS por certificado, com orçamento por IP e bloqueio escalonado.

**Para quem não é:** quem precisa de A3/token/smart card, de acesso multiusuário em rede ou de sincronização em nuvem. Isso o app deliberadamente não faz — veja [Limites honestos](#limites-honestos).

---

## Comece em 5 minutos

Pré-requisitos: **Windows 10/11 x64**, **Node.js 22+** e um certificado **A1 (.pfx/.p12)** válido.

```powershell
npm install
npm run dev
```

O `dev` sobe o renderer na porta **3002**, recompila apenas `electron/` e `shared/` em watch e abre o Electron quando tudo está pronto. **Por padrão ele já usa o perfil isolado e rápido**: banco novo em `%LOCALAPPDATA%\aurumbit-portal-dev`, sem certificados/documentos de produção, sem watcher sobre a raiz fiscal e com os workers fiscais limitados a 2 threads (`AURUMBIT_DFE_WORKERS=2` — nunca `0`, nenhuma ferramenta é desligada). `npm run dev:light` é apenas um alias do `dev`.

Quando precisar testar coleta/emissão com os **dados reais** do usuário, peça isso explicitamente:

```powershell
npm run dev:full     # perfil real: certificados, documentos e filesRoot do usuário
```

Outros comandos do dia a dia:

```powershell
npm run dev:doctor   # diagnostica sincronização ativa, artefatos, RAM, porta e banco real
npm run dev:measure  # mede boot/RAM/CPU contra os orçamentos: ≤20 s, ≤1800 MB, ≤45% CPU média
npm run dev:clean    # apaga .next e dist-electron (pare o dev antes)
```

Se o Microsoft Defender estiver claramente travando o I/O do checkout, existe um script **opt-in** para exclusões da pasta do projeto, `node_modules`, `.next`, `dist-electron` e — somente se você informar — da raiz fiscal:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-defender-exclusions.ps1
# com a raiz fiscal:
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-defender-exclusions.ps1 -FilesRoot 'D:\Fiscal'
```

Ele exige execução como Administrador, imprime um aviso de segurança e **nunca** é chamado automaticamente por `npm run dev`, hooks ou CI. Exclusões reduzem a proteção em tempo real: use apenas depois de medir que o Defender é o gargalo (e reverta com `Remove-MpPreference -ExclusionPath '<caminho>'`).

Quando quiser a versão "de verdade":

```powershell
npm run build
npm start          # roda o artefato compilado
npm run dist       # gera o instalador NSIS em dist/
```

> A URL de atualização em `electron-builder.yml` ainda é um placeholder (`updates.aurumbit.invalid`). Troque antes de distribuir.

### O primeiro dia de uso, na ordem certa

1. **Cadastre um cliente** em Clientes — PF ou PJ, com validação de CPF/CNPJ e autorização do titular (LGPD).
2. **Importe o certificado A1** dele em Certificados — do arquivo `.pfx` ou direto do repositório do Windows — e vincule ao cliente.
3. **Cadastre a credencial** (usuário/senha) se o portal usar senha, ou pule se for só certificado.
4. **Abra o portal pela tela Acessos** — o app escolhe o certificado certo no handshake TLS e isola a sessão só para aquele cliente.

Pronto. A partir daí, abrir o portal do cliente vira um clique.

---

## O que você encontra aqui dentro

O app é organizado em três grupos na barra lateral — **Operação**, **Trabalho** e **Sistema**. Abaixo, o que cada parte faz na prática.

### Operação — o dia a dia

**Acessos (a tela inicial).** Sua vitrine de portais. Cada card mostra o portal, quantas sessões estão abertas, se o login é por certificado ou senha e se algo precisa de atenção (certificado a vencer, automação com falha). Um clique abre o portal isolado. Dá para favoritar, buscar e filtrar.

**Clientes.** O cadastro central. PF e PJ com CPF/CNPJ validados localmente, consentimento do titular, tags, sócios vinculados (o CPF do sócio mora dentro da empresa, não duplicado na lista), arquivamento sem apagar histórico, exportação CSV e campo de honorários. Também gera **relatórios em PDF com papel timbrado**: lista de clientes e ficha por cliente (sem expor senhas).

**Obrigações.** O mês do escritório em uma tela. Você monta um catálogo (SPED, DCTF, FGTS, eSocial…), diz quais clientes têm quais obrigações e o app mostra a **agenda mensal com baixa por vencimento** — a competência do documento é sempre o mês anterior à entrega (ex.: competência `11/2026` vence em `12/2026`) —, alertas de vencimento na central de avisos e feriados com ícone e cor próprios. A baixa é reconciliada automaticamente com o documento protocolado. Dá para copiar obrigações entre clientes e reaproveitar grupos.

**Certificados.** Onde os A1 moram. Importação de `.pfx/.p12` (até 20 arquivos por vez) ou leitura do `Cert:\CurrentUser\My`, com validação de senha, titular, validade e impressão digital. Um certificado pode atender vários clientes — cada vínculo pede autorização. Tem teste de apresentação mTLS, instalação/remoção no Windows e backup `.pvbackup` protegido por frase-senha.

### Trabalho — produzir e protocolar

**Sessões.** Cada portal aberto é uma janela própria, com partição persistente (`persist:client:<id>[:cert:<id>]`), allowlist de domínios e **seleção explícita do certificado no handshake TLS**: o app só apresenta o certificado daquela sessão, e só para hosts `.gov.br` ou domínios declarados do serviço. Sem correspondência, a autenticação é cancelada e auditada — em vez de vazar o certificado errado.

**Login assistido.** Cada serviço tem uma "receita" de login gerada no cadastro: preencher usuário/senha, detectar que logou, lidar com captcha e segundo fator. Nos serviços gerados automaticamente, o app clica em **Entrar sozinho** por padrão — desligue no cadastro do serviço se preferir revisar antes de enviar.

**Assinatura digital de PDFs (PAdES-B-T).** Assine lotes com o mesmo A1 do cofre, sem instalar nada e sem o documento sair da máquina. Carimbo visual em português com posição livre (arraste sobre o preview), marca d'água, **carimbo de tempo RFC 3161 obrigatório** (se a TSA estiver fora do ar, a assinatura é bloqueada em vez de sair sem validade) e preservação de assinaturas já existentes. O original nunca é sobrescrito (`nome-assinado.pdf`, `(2)`, `(3)`…; limite de 50 MB).

**Arquivos e Automação Documental.** Na primeira vez que você escolhe a raiz, o app semeia uma estrutura de pastas por cliente (`ARMAZENAMENTO`, `DEPARTAMENTOS`, `DOCUMENTAÇÃO DA EMPRESA`, sócios…) e a partir daí ajuda a **encontrar, extrair e protocolar documentos**: editor de âncoras, extração local com competência canônica, dry-run antes de mover, painel "Prontos para protocolar × Atenção necessária" na visão mensal e mandato explícito por par cliente/obrigação (com opt-in e herança de padrão). Arquivar não é prova de entrega: a baixa direta exige confiança alta, protocolo oficial, ausência de conflito e mandato ativo.

### Sistema — confiança e controle

**Auditoria.** Todo evento sensível fica registrado — com filtros, exportação CSV/JSON e *redaction* automática de senhas, tokens, cookies, PFX e chaves. Dá para saber quem fez o quê, quando, em nome de quem.

**Configurações.** Preferências locais (tempos de revelação, limite de sessões, tema claro/escuro, comportamento ao fechar), informações do sistema, logs e atualização. É aqui também que ficam os interruptores dos módulos opcionais.

**E-mail.** O canal de comunicação do produto hoje: contas por SMTP/IMAP ou login com Google/Microsoft (OAuth2), caixa de entrada, envio, sincronização, rotinas e comunicados em massa para clientes. Tokens e segredos ficam no cofre; o módulo pode ser desligado em Configurações. WhatsApp é a próxima etapa planejada (API oficial da Meta) e ainda não está disponível. Detalhes em `docs/adr/0010-*` e no plano `docs/comunicacao/PLANO_V4_WHATSAPP_OFICIAL.md`.

---

## NFS-e — coleta de documentos fiscais

O módulo NFS-e **não emite mais notas**: a emissão foi descontinuada e o produto passou a cobrir apenas a **coleta de documentos fiscais NFS-e** (XML e PDF) do ADN Contribuintes. O acervo vai para o caminho canônico (`DEPARTAMENTOS/FISCAL/NFS-e/AAAA/MM.AAAA/{ENTRADA|SAIDA}/`) sem nunca sobrescrever arquivo.

- A coleta roda por **NSU** com cursor persistido, **mTLS ICP-Brasil** e certificado A1 do próprio cliente. O **Worker DF-e** a agenda e o botão manual compartilha o mesmo lock — nunca há duas consultas ao ADN para a mesma empresa/ambiente.
- Cada documento é classificado como **entrada (tomada)**, **saída (prestada)** ou **indefinida** pela participação da empresa no XML — nunca por suposição.
- **PDF** oficial do ADN quando disponível; senão DANFSe auxiliar no padrão nacional (NT 008).
- A **Central de notas fiscais** exibe a NFS-e coletada como um modelo (somente leitura); importar, remover e regenerar PDF ficam em `/nfse/coletas`.
- Produção continua **fail-closed**: exige transporte mTLS real e as flags de produção.

As decisões estão nos ADRs 0011 e 0016–0020. O padrão de coleta está em `docs/NFSE_PADRAO_ATUAL.md`.

---

## Portais que já vêm prontos

13 serviços embutidos. Todos aceitam **certificado + senha** (padrão: certificado), exceto o ISS de Paracuru, que é **só senha**:

| Portal | Categoria | Acesso |
| --- | --- | --- |
| gov.br, Redesim, e-CAC, FGTS Digital, eSocial, DTE Trabalhista, Simples Nacional, Registrato, Pendências CNPJ | Governo Federal | Certificado ou senha |
| JUcec-CE, SIGA SEFAZ-CE, DTE SEFAZ-CE | Governo Estadual | Certificado ou senha |
| Paracuru — SpeedGov (ISS/NFS-e) | Prefeitura | Somente senha |

Prefeituras (ISS/NFS-e) **não** vêm embutidas — cada município tem URL e domínios próprios. Cadastre em **Configurações → Novo site** (ou na Store, **Novo site**): URL HTTPS, domínios permitidos e a receita de login é gerada sozinha. É assim que se configura, por exemplo, o ISS de Fortaleza.

---

## Como é feito por dentro

```
┌ Electron main (Node.js) ─────────────────────────────┐
│  SQLite + Drizzle · Vault AES-256-GCM + DPAPI        │
│  Certificados (PFX, loja Windows, mTLS) · Sessões    │
│  Assinatura PAdES · Fila NFS-e · Agendador           │
│  IPC validado com Zod · Auditoria · app:// + CSP     │
└──────────────────┬───────────────────────────────────┘
                   │ preload (contextBridge, API tipada)
┌ Renderer ────────▼───────────────────────────────────┐
│  Next.js estático · Acessos · Clientes · Obrigações  │
│  Certificados · Assinatura · NFS-e · Arquivos        │
└──────────────────┬───────────────────────────────────┘
                   │ WebContentsView isolada por cliente
┌ Portal remoto ───▼───────────────────────────────────┐
│  HTTPS — sessão só daquele cliente/certificado      │
└──────────────────────────────────────────────────────┘
```

O renderer **nunca** encosta em segredo nem fala com portal diretamente: tudo passa pelo preload e pelo IPC validado. Segredos e PFX ficam cifrados com **AES-256-GCM** e a chave-mestra protegida pelo **DPAPI** do Windows. Decisões estruturantes em `docs/adr/` (0001 local-only, 0003 isolamento de sessão, 0004 cofre, 0008 PAdES, 0009 arquivos, 0010 comunicação, 0011–0023 NFS-e, obrigações, DF-e e orquestrador).

---

## Segurança sem juridiquês

- **Nada sai da máquina.** Sem telemetria, sem nuvem. A única rede opcional é a verificação de atualizações (desligada por padrão) e, se você configurar, os provedores do módulo de e-mail.
- **Segredos cifrados, não "escondidos".** AES-256-GCM no cofre, chave-mestra no DPAPI do usuário do Windows. O banco não é todo criptografado — só os campos sensíveis.
- **Janela isolada de verdade.** `contextIsolation`, `sandbox`, sem Node no renderer, CSP restritiva, protocolo interno `app://`, downloads executáveis bloqueados, câmera/mic/geolocalização negados.
- **A3/PIN nunca são pedidos nem guardados.** Só A1.
- **Tudo auditado, nada vazado.** Logs passam por *redaction*; consulta de CNPJ via BrasilAPI é opt-in; na NFS-e, a auditoria grava hash da chave de acesso, nunca o XML cru; na assinatura, só o hash vai à TSA — o PDF nunca trafega.

Antes de usar em produção, leia `docs/SECURITY.md`, `docs/PRIVACY.md` e `docs/TERMS.md`.

---

## Scripts do dia a dia

| Comando | Para que serve |
| --- | --- |
| `npm run dev` / `dev:light` | Dev rápido com perfil isolado (padrão): renderer + main em watch + Electron. |
| `npm run dev:full` | Mesmo dev, mas com os dados reais do usuário (certificados, documentos e raiz fiscal). |
| `npm run dev:doctor` | Diagnóstico do ambiente antes de abrir o dev. |
| `npm run dev:measure` | Gate de carga: mede boot/RAM/CPU e cobra os orçamentos (≤20 s, ≤1800 MB, ≤45% CPU média). |
| `scripts/dev-defender-exclusions.ps1` | Opt-in: exclusões do Defender para o checkout/artefatos (exige Admin; veja [Comece em 5 minutos](#comece-em-5-minutos)). |
| `npm run build` / `npm start` | Compila tudo e abre o artefato. |
| `npm run typecheck` / `lint` / `format` | Os três gates de código. |
| `npm run verify` | O portão único: typecheck + lint + format + testes. Rode antes de abrir PR. |
| `npm test` | Testes unitários (Vitest, ≈2.2 mil testes em 264 arquivos). |
| `npm run test:stress` | Carga pesada: 500 clientes, matriz de obrigações, PAdES em lote, auditoria com redaction. |
| `npm run test:e2e` | Compila e roda Playwright + Electron de verdade. |
| `npm run test:coverage` | Cobertura. |
| `npm run db:generate` | Regenera artefatos do Drizzle. |
| `npm run dist` / `dist:dir` | Instalador NSIS / pasta empacotada. |

Diagnóstico do certificado A1 (só leitura): `npm run spike -- --check-only` · ver `docs/SPIKE_GO_NO_GO.md`.

---

## Antes de dar push

Cada `git push` passa por um hook local (`.githooks/pre-push`, instalado pelo `npm install`) que roda, nesta ordem, os mesmos gates rápidos do CI:

```
format:check → lint → typecheck → testes unitários
```

Se algo falhar, **o push é cancelado** — o vermelho nunca chega ao GitHub. Stress e build rodam no CI; para rodá-los localmente: `AURUMBIT_PUSH_STRESS=1 git push` ou `AURUMBIT_PUSH_FULL=1 git push`.

- Hook ativo? `git config --get core.hooksPath` → `.githooks`
- Emergência (com obrigação de corrigir depois): `AURUMBIT_SKIP_PUSH_GATES=1 git push`
- Se `npm test` falhar no fixture PFX, apague `scripts/spike/.certs/spike-a1-test.pfx` — ele é recriado sozinho (é gitignorado de propósito).

No GitHub, cada push na `main` roda **Validate** (gates + stress + build) e depois **Package** (`electron-builder --dir` + gate `verify-release`).

---

## Testes e qualidade

```powershell
npm run verify          # o portão: typecheck + lint + format + unitários
npm test                # unitários (Vitest) — ≈2.2 mil testes, 264 arquivos
npm run test:stress     # carga: clientes, credenciais, obrigações, PAdES, auditoria
npm run test:e2e        # ponta a ponta com Electron + Playwright
```

Cobertura de verdade, não de enfeite: cofre e criptografia, parsing de PFX, seleção de certificado, partições de sessão, receitas de login, redaction da auditoria, geometria do carimbo e **fluxo pesado com volume** (seed de 500 clientes, 400 credenciais com detecção de reúso, matriz 60×15 com agendador e deduplicação, PAdES em lote, E2E com volume pela UI).

Evidências e vereditos em `docs/qa/QA-STRESS-REPORT.md` (**APPROVED**), `docs/qa/QA-STRESS-AGENTIC-FLOW.md` (metodologia) e, para o módulo fiscal, `docs/QA_CONFERENCIA_NFSE.md` + `docs/relatorio-auditoria-nfse-2026-12-02.md`.

---

## Onde ler mais

| Documento | O que tem lá |
| --- | --- |
| `docs/USER_GUIDE.md` | O guia de uso, tela a tela. |
| `docs/INTEGRACAO_PORTAL_NACIONAL.md` | Como a NFS-e fala (e até onde fala) com o SEFIN. |
| `docs/NFSE_PADRAO_ATUAL.md` · `NFSE_GUARDRAILS.md` · `NFSE_TOMADAS_ENTRADAS_SAIDAS.md` | O padrão vigente da coleta NFS-e, seus limites e a classificação entradas × saídas. |
| `docs/relatorio-auditoria-nfse-2026-12-02.md` | Auditoria do módulo NFS-e: o que falta para produção. |
| `docs/ARQUITETURA_PASTAS_CLIENTES.md` | A árvore de pastas por cliente e seus gatilhos. |
| `docs/SECURITY.md` · `PRIVACY.md` · `TERMS.md` · `SUPPORT.md` | Modelo de ameaça, LGPD, termos e suporte. |
| `docs/SPIKE_GO_NO_GO.md` | A decisão técnica do certificado A1. |
| `docs/adr/` | As 23 decisões de arquitetura, do local-only à NFS-e e às obrigações. |
| `docs/ESTILO_DOCUMENTACAO.md` | Como a documentação é classificada, escrita e mantida. |
| `DESIGN.md` | O design system (tokens, temas, componentes, motion). |
| `media/README.md` | O vídeo promocional 9:16 de 90 s. |

---

## Limites honestos

Todo software tem bordas. Estas são as nossas, declaradas de propósito:

- Só **Windows x64**. Sem macOS ou Linux.
- Só **A1**. A3, token, smart card e PIN não são suportados — e nunca serão pedidos.
- Sem bloqueio automático por inatividade nem purga automática da auditoria nesta versão (`idleLockMinutes` e `retainAuditDays` existem nas configurações, mas sem efeito automático).
- Sessões mantêm cookies em disco após fechar; não há limpeza automática por sessão.
- A remoção de certificado atua só em `CurrentUser\My`; a cadeia ICP-Brasil é validada no handshake do Windows, não ativamente pelo app.
- O teste de injeção usa um servidor mTLS local: confirma que o Windows/Chromium apresenta o certificado, não que um portal específico vai aceitar.
- Assinatura de PDF: sem PDF com senha, uma por vez (fila), 50 MB, TSA padrão pública sem SLA.
- Sem backup automático do banco; backups de PFX saem um a um como `.pvbackup` (ainda sem importação/restauração pela interface).
- NFS-e: homologação simulada, DANFSe placeholder, sem XSD/Manifestação do Adquirente ainda — **não usar em produção**.
- A trilha de auditoria detecta adulteração por hash chain, mas a remoção da **última** linha é indistinguível de evento legado.

---

## Problemas comuns

| Sintoma | O que fazer |
| --- | --- |
| `safeStorage/DPAPI indisponível` | Abra com o mesmo usuário do Windows que criou o cofre; não copie só o `vault.key`. |
| Certificado não é oferecido | Confira instalação em `CurrentUser\My`, chave privada, validade, cadeia ICP-Brasil e vínculo com o cliente. |
| Senha do PFX rejeitada | Teclado e maiúsculas; o app nunca guarda a senha em claro. |
| Assinatura PAdES falha | Validade do certificado, URL da TSA (botão "Testar TSA") e se o PDF tem senha. |
| App não abre | Veja `%APPDATA%\aurumbit-portal\logs\aurumbit-portal.log` e rode `npm run spike -- --check-only`. |
| Portal recusado por cadeia incompleta | Instale a cadeia ICP-Brasil no Windows e repita o teste. |
| Push bloqueado | `npm run verify`, corrija, tente de novo. Emergência: `AURUMBIT_SKIP_PUSH_GATES=1 git push`. |

Mais em `docs/SUPPORT.md`.

---

## Licença e uso

Projeto **privado**, sem licença pública. Uso restrito à organização responsável — ver `docs/TERMS.md`.

<div align="center">

---

**AurumBit Portal** — para quem opera portais públicos em escala, sem perder o fio de nenhum cliente.

</div>
