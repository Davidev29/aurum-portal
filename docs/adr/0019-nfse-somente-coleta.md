# ADR 0019 — NFS-e somente coleta; fim do módulo de emissão

- **Status:** Aceito
- **Data:** 09/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** 0011 (Main local-only), 0012 (gateway), 0013 (fila/lease), 0014 (tenant/perfil),
  0015 (numeração/reemissão), 0016 (acervo canônico), 0017 (fail-closed), 0018 (entradas × saídas),
  0020 (coleta no Worker DF-e e Central de notas)

## Contexto

O módulo NFS-e foi construído como **emissor nacional**: DPS, fila com lease, perfis de serviço
versionados, tomadores, numeração, eventos, exportação em lote, parâmetros municipais e
checklist de homologação (ADRs 0012–0015). Em paralelo, ele também **coleta** documentos
fiscais do ADN Contribuintes (`GET /contribuintes/DFe/{NSU}`), arquiva o par XML+PDF no acervo
canônico e classifica a direção fiscal (ADR 0018).

O produto decidiu que a **emissão de NFS-e não faz mais parte da oferta**. O que se deseja do
módulo é exclusivamente a **coleta de documentos fiscais NFS-e (XML e PDF)**, incluindo a
importação manual de arquivos. A habilitação de empresas como emissoras
(`clients.nfse_emission_enabled` e metadados) também deixa de existir.

A manutenção da emissão tem custo alto e risco fiscal: a documentação oficial apontava
bloqueadores de conformidade (validação XSD oficial, aderência ao Anexo I/VI, eventos do
Anexo II, parametrização municipal) e um veredito de não aptidão para produção. A coleta é um
escopo menor, verificável e útil isoladamente.

## Decisão

1. **A emissão de NFS-e é descontinuada**: remove-se o fluxo de DPS (`emitir`, `preview`,
   `reemitir`), fila de jobs, perfis de serviço, tomadores, numeração, eventos de emissão
   (cancelamento/substituição/registro), exportação em lote, parâmetros municipais,
   homologação, diagnóstico de prontidão fiscal e a habilitação de emissor por empresa.
2. **Permanece a coleta**: distribuição ADN Contribuintes por NSU, cursor persistido
   `nfse_nsu_control`, acervo `nfse_collected_notes`, classificação de direção, importação
   manual de XML/PDF, DANFSe oficial quando disponível e renderer local NT 008 como fallback.
3. **A flag de emissor por empresa é removida em duas etapas**: primeiro o código deixa de
   lê-la/escrevê-la (uma release), depois as colunas são removidas por migração destrutiva com
   backup. O mesmo vale para as tabelas de emissão.
4. **Flags mantidas**: `nfseModuleEnabled`, `nfseRealTransportEnabled`,
   `nfseProductionEnabled`. A coleta em produção continua fail-closed: exige transporte real
   mTLS **e** produção habilitada.
5. **Fail-closed e auditoria continuam obrigatórios** para a coleta (ADR 0017): cofre
   bloqueado, certificado ausente/inválido, ambiente incerto ou contrato desconhecido não
   podem resultar em dado fiscal inventado.
6. **A janela exclusiva do emissor é removida**: a coleta passa a viver na Central de notas
   fiscais (leitura) e em `/nfse/coletas` (gestão), na janela principal.
7. **O histórico de notas emitidas é preservado**: antes de dropar `nfse_notes`, o índice e os
   documentos são importados para `nfse_collected_notes` apontando para os mesmos arquivos do
   acervo (sem cópia nem duplicação), para que a Central continue mostrando o histórico.

EC-e/Outros módulos: `mtls-transport.ts` (usado pelo DF-e) e `xml-dsig.ts::pfxToPem` (usado
pela manifestação NF-e) **não** são propriedade do módulo de emissão e permanecem.

## Alternativas consideradas

- **Manter a emissão em modo somente leitura/histórico.** Rejeitada: ainda exigiria manter
  gateway, assinatura, XSD e conformidade em produção; o produto decidiu encerrar o escopo.
- **Remover a coleta junto com a emissão.** Rejeitada: a coleta é exatamente o que o produto
  decidiu manter.
- **Remover tudo em uma única release (código + banco).** Rejeitada: sem período de observação
  e backup, um erro de migração pode destruir dados de coleta que não têm outra fonte.

## Consequências

- **Positivas:** menor superfície fiscal e de risco jurídico; menos código e testes a manter;
  foco da equipe na coleta e na Central de notas; a flag de emissor deixa de poluir o cadastro
  de clientes.
- **Negativas:** usuários não emitem mais NFS-e pelo sistema (emitem no Emissor Público
  Nacional/portal municipal); o módulo NFS-e fica reduzido a coleta e precisa de nova
  identidade de navegação; o acervo precisa de tratamento de legado.
- **Invariantes que permanecem:** acervo canônico sem sobrescrita (ADR 0016), par XML fiscal
  imutável + PDF (oficial ou auxiliar), classificação de direção por evidência (ADR 0018),
  fail-closed e auditoria sem PII (ADR 0017).
