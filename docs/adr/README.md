# Decisões de arquitetura (ADRs)

Registro das decisões estruturantes do AurumBit Portal.

| ADR | Título | Status |
| --- | --- | --- |
| [0001](0001-local-only-architecture.md) | Arquitetura local-only | Aceita |
| [0002](0002-electron-nextjs-static-export.md) | Electron + Next.js com export estático | Aceita |
| [0003](0003-session-isolation-and-certificate-selection.md) | Isolamento por cliente e certificado | Aceita |
| [0004](0004-vault-dpapi-aes-gcm.md) | Cofre local com DPAPI e AES-256-GCM | Aceita |
| [0005](0005-secrets-encryption.md) | Tratamento de segredos, revelação e cópia | Aceita |
| [0006](0006-gov-sso-certificate-urls.md) | Normalização de URLs e injeção de certificado gov.br | Aceita |
| [0007](0007-external-cnpj-lookup-opt-in.md) | Consulta externa de CNPJ somente com opt-in | Aceita |
| [0008](0008-pdf-signature-pades.md) | Módulo de assinatura de PDF (PAdES-B-T) | Aceita |
| [0009](0009-arquivos-automacao-documental.md) | Módulo de Arquivos e Automação Documental | Aceita |
| [0010](0010-comunicacao-e-entrega-clientes.md) | Comunicação e Entrega de Clientes | Revisão 2.7 proposta (canal Telegram superado pelo plano v4) |
| [0011](0011-nfse-modulo-main-local-only.md) | Módulo NFS-e no Main, local-only; renderer só IPC | Aceita |
| [0012](0012-nfse-gateway-versionado.md) | Porta `NfseGateway` com adaptadores, leiaute versionado | Aceita (emissão superada em parte pelo 0019) |
| [0013](0013-nfse-fila-lease-idempotencia.md) | Fila persistente com lease, idempotência e consulta pré-retry | Aceita (emissão superada em parte pelo 0019) |
| [0014](0014-nfse-tenant-perfil-versionado.md) | Tenant = prestador; tomador filho; perfil versionado | Aceita (emissão superada em parte pelo 0019) |
| [0015](0015-nfse-numeracao-reemissao.md) | Numeração transacional sem reutilização; reemissão | Aceita (emissão superada em parte pelo 0019) |
| [0016](0016-nfse-armazenamento-canonico.md) | Caminho canônico e PDF local NT 008 | Aceita |
| [0017](0017-nfse-fail-closed-auditoria.md) | Fail-closed e auditoria bloqueante | Aceita |
| [0018](0018-nfse-tomadas-entradas-saidas.md) | Entradas × Saídas; tomadas com PDF+XML via API | Aceita |
| [0019](0019-nfse-somente-coleta.md) | NFS-e somente coleta; fim do módulo de emissão | Aceita |
| [0020](0020-nfse-coleta-worker-central.md) | Coleta NFS-e no Worker DF-e e na Central de notas | Aceita |
| [0021](0021-competencia-referencia-mes-entrega.md) | Competência de referência × mês de entrega das obrigações | Aceita |
| [0022](0022-reconciliacao-baixa-auto-remediacao.md) | Reconciliação automática da baixa com autorremediação | Aceita |
| [0023](0023-orquestrador-autonomo-coleta-saida.md) | Orquestrador autônomo da coleta de saída com especialistas limitados | Aceita |

> **ADRs são registro histórico.** O corpo de um ADR aceito não é reescrito: quando uma
> decisão é superada em parte, o status aponta o sucessor e o texto original permanece. Os
> ADRs 0012–0015 descrevem a arquitetura de emissão da NFS-e, descontinuada pelo
> [ADR 0019](0019-nfse-somente-coleta.md); a coleta segue nos ADRs 0016–0018 e 0020. O
> [ADR 0010](0010-comunicacao-e-entrega-clientes.md) elegeu o Telegram como MVP de canal,
> decisão superada na prática pelo e-mail implementado e pelo
> [plano v4](../comunicacao/PLANO_V4_WHATSAPP_OFICIAL.md) (WhatsApp oficial).

## Quando criar um novo ADR

Crie um ADR quando a mudança:

- alterar o modelo de ameaça ou a fronteira de confiança;
- mudar o local de armazenamento, a criptografia ou o ciclo de vida de segredos;
- alterar o isolamento de sessões ou a seleção de certificados;
- introduzir comunicação remota, telemetria, backend ou sincronização;
- trocar a stack de desktop, o modelo de distribuição ou o formato de backup.

Use o formato: contexto, decisão, consequências (positivas e negativas) e alternativas consideradas. ADRs aceitos não devem ser reescritos; uma decisão posterior deve substituí-los com um novo registro.
