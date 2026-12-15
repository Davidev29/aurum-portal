# 06 — Leiautes e esquemas antigos da NFS-e Nacional

> **Documento histórico.** Estudo datado de 3 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada e removida do código ([ADR 0019](../../adr/0019-nfse-somente-coleta.md)); hoje o
> módulo NFS-e faz somente coleta de documentos do ADN Contribuintes. Este texto não descreve o
> escopo atual; consulte [Módulo NFS-e](../../../knowledge/nfse.md) para o presente.

- **Data:** 2026-12-03
- **Escopo:** página oficial "Leiaute e esquemas antigos (julho de 2022 a 28/09/2025)" e contraste com a documentação atual de produção; avaliação do repositório `C:\Users\david\OneDrive\Documentos\MULTI-GOV`.
- **Método:** leitura da página oficial legada e da página "Documentação Atual (Produção)" via `webfetch`; inspeção de código (`electron/main/nfse/infrastructure/dps-builder.ts`, `electron/main/nfse/domain/emitir-schema.ts`, `electron/main/nfse/application/emission-service.ts`, `electron/main/nfse/handlers.ts`), manifesto de catálogos (`shared/catalogos/catalog-manifest.json`) e auditoria interna (`docs/relatorio-auditoria-nfse-2026-12-02.md`).
- **Limitação:** não foi feito download/inspeção do conteúdo interno dos ZIP/XLSX/PDF legados; o inventário abaixo reflete o que a página oficial publica e rotula.

## Resumo executivo

A página oficial de "Leiaute e esquemas antigos" arquiva artefatos do período **julho de 2022 a 28/09/2025**, centrados no pacote **V1.00.02 / XSD v1.00 (produção)**. A documentação atual de produção, por sua vez, publica **XSD NFSe v1.01 (09/02/2026)** e anexos de layout/domínio v1.01/v1.00 conforme o artefato.

O sistema MULTI-GOV **já declara explicitamente o leiaute vigente 1.01** (`NFSE_VERSIONS.leiauteVersion = '1.01'`, `xsdVersion = 'v1.01-20260209'`) e o schema de entrada aceita apenas `leiaute: '1.01'`. **Não foram encontrados no código referências a `1.00.02`, `v1.00` de DPS/XSD legado, ou defaults `1.0` de leiaute.** O risco principal não é uso ativo do layout antigo, e sim **confusão documental/operacional**: coexistência de versões antigas no portal, números de versão parecidos (1.00/1.01), anexos atuais com `v1.00` em outros domínios, e ausência de validação XSD real contra o pacote v1.01 vendorizado.

**Veredito:** baixo risco de emissão com leiaute legado *hoje*, desde que o caminho atual seja o único; médio risco de regressão/confusão futura sem controles de versionamento, vendorização e validação XSD.

## Inventário legado (página oficial)

| Artefato publicado | Versão/identificação na página | Última modificação exibida | Período/vigência indicado | Observação |
|---|---:|---:|---|---|
| `ManualIntegradoSNNFSe_V1.00.02-Produção.pdf` | V1.00.02 (Produção) | 29/09/2025 14h01 | Julho/2022 a 28/09/2025 (título da página) | Rotulado como "Minuta - Manual Integrado V1.00.02 - Produção". |
| `Manual Portal Municipal NFs-e v11.pdf` | v11 | 29/09/2025 14h01 | Julho/2022 a 28/09/2025 | Rotulado como "Minuta - Manual Portal Municipal". |
| `AnexoIV-LeiautesRN_ADN-SNNFSe_V1.00.02-Produção.xlsx` | V1.00.02 (Produção) | 29/09/2025 14h01 | Julho/2022 a 28/09/2025 | Planilha de layout/RNG ADN; nomenclatura "Anexo IV" aqui é do pacote legado e não deve ser confundida com anexos atuais. |
| `xsd_pl_nfse_1-00-producao.zip` | V1.00.02 / XSD produção 1.00 | 29/09/2025 14h01 | Julho/2022 a 28/09/2025 | "Minuta - Pacote de esquemas XSD V1.00.02 - Produção". É o artefato de maior risco de confusão técnica. |
| `Manual-portal-municipal-nfs-e-v11.pdf` (minuta Painel Adm. Municipal) | v11 (minuta) | 10/12/2025 20h07 | Arquivado na página legada | Atualizado depois do corte 28/09/2025, mas permanece na seção antiga; reforça que a página é arquivo histórico, não fonte vigente. |

**Leitura de vigência:** o próprio título da página delimita o acervo como "julho de 2022 a 28/09/2025". A presença de item com modificação em 10/12/2025 indica manutenção do arquivo histórico, não retomada de vigência do leiaute 1.00.02.

## Documentação atual de produção (contraste)

Fonte: página "Documentação Atual (Produção)", atualizada em 25/11/2026 na captura.

| Artefato atual | Versão/data | Papel |
|---|---|---|
| `NFSe-ESQUEMAS_XSD-v1.01` | `v1.01-20260209` | Pacote XSD vigente para validação estrutural/contratual. |
| `ANEXO_I-SEFIN_ADN-DPS_NFSe-SNNFSe-v1.01` | 20260209 | Layout canônico DPS/NFS-e. |
| `ANEXO_II-SEFIN_ADN-PEDREGEVT_EVT-SNNFSe-v1.01` | 20260122 | Eventos. |
| `ANEXO_A-MUNICIPIO_IBGE-PAISES_ISO2-v1.00` | 20251210 | Domínio municípios/países; **v1.00 aqui é atual para este anexo**, não leiaute DPS legado. |
| `ANEXO_B-NBS2-LISTA_SERVICO_NACIONAL-SNNFSe-v1.01` | 20260122 | NBS/serviço nacional. |
| `ANEXO_C-INDOP_IBSCBS-SNNFSe-v1.01` | v1.01 | Indicador de operação IBS/CBS. |
| `ANEXO_III/IV/V` | v1.00 20251216 | CNC/ADN/Painel Adm. Municipal; também são versões atuais desses anexos. |

**Ponto crítico de confusão:** "v1.00" aparece em anexos atuais (A, III, IV, V) e também no pacote XSD legado. O número de versão, isoladamente, não identifica vigência; é obrigatório qualificar **qual artefato** (DPS/XSD x Anexo A/B/C...).

## Avaliação de risco no sistema

| ID | Risco | Evidência no sistema | Severidade | Probabilidade | Avaliação |
|---|---|---|---|---|---|
| R1 | Emissão com leiaute/XSD legado 1.00.02 | Não encontrado `1.00.02`/`v1.00` de DPS no código NFS-e; `NFSE_VERSIONS.leiauteVersion='1.01'` e `xsdVersion='v1.01-20260209'` em `electron/main/nfse/infrastructure/dps-builder.ts:3-10`; XML usa `versao="${NFSE_VERSIONS.leiauteVersion}"` (`dps-builder.ts:96`). | Alta | Baixa | **Mitigado no código atual**. Risco residual se alguém reintroduzir literal antigo. |
| R2 | Aceitação de leiaute antigo pela borda de entrada | `leiauteSchema = z.enum(['1.01'])` e default `1.01` em `electron/main/nfse/domain/emitir-schema.ts:12,106`; preview/emit usam o schema. | Alta | Baixa | **Bom controle**. Qualquer `1.00/1.00.02` deve falhar na validação. |
| R3 | Confusão entre "Anexo v1.00 atual" e "layout legado v1.00.02" | `shared/catalogos/catalog-manifest.json` registra `anexoA: v1.00-20251210` (atual) ao lado de `leiauteVersion: 1.01`. A página legada tem `AnexoIV...V1.00.02`. | Média | Média | **Risco real de interpretação humana/operacional**. Pode levar a troca errada de artefatos em manutenção. |
| R4 | Validação apenas estrutural, sem XSD v1.01 vendorizado | `validateDpsXmlStructure` checa tags mínimas (`dps-builder.ts:114-140`); `NFSE_VERSIONS.xsdPackageHash` é `sha256:vendored-nfse-esquemas-xsd-v1-01` (`dps-builder.ts:9`) — indica intenção, mas não prova pacote XSD presente/validado em runtime. Busca por `**/nfse/**/*xsd*` não retornou arquivos. | Alta | Média | **Lacuna de conformidade**: pode aceitar XML incompatível com XSD 1.01 ou mascarar divergência de layout. Não implica uso do legado, mas reduz segurança contra qualquer desvio. |
| R5 | Regressão por documentação/código histórico | Auditoria interna de 2026-12-02 cita estado anterior com `leiaute '1.0'` como achado histórico (`docs/relatorio-auditoria-nfse-2026-12-02.md`). Há outros estudos em `docs/` mencionando artefatos antigos. | Média | Média | **Risco de copy/paste/regressão** se desenvolvedores usarem docs antigos sem verificar vigência. |
| R6 | Congelamento de versão incompleto no snapshot | `emission-service.ts` congela `leiauteVersion`, `ntVersion`, `catalogVersion`, `xsdPackageHash` (`:435-438`) e inclui versão em respostas. Porém a cadeia depende de constantes centralizadas; não há tabela de versões por competência/vigência. | Média | Média | Bom para estado atual; insuficiente para transição futura de leiaute (1.01 -> 1.02, etc.). |
| R7 | Uso acidental de pacote legado baixado do portal | A página legada está pública e acessível. Sem política interna, um desenvolvedor pode baixar `xsd_pl_nfse_1-00-producao.zip` para "testar rápido". | Alta | Baixa/Média | **Controle processual ausente**. Deve ser bloqueado por governança de artefatos. |

## Controles recomendados

### Imediatos (P0)

1. **Vendorização canônica do XSD vigente**: incluir `NFSe-ESQUEMAS_XSD-v1.01-20260209` em diretório versionado do repo (ex.: `electron/main/nfse/schemas/xsd/v1.01-20260209/`), com `manifest.json` contendo fonte, data de download, SHA-256 real do ZIP e dos XSDs relevantes.
2. **Validação XSD real no pipeline de emissão**: antes de assinar/enviar, validar DPS contra XSD 1.01. Falha de validação = bloqueio (fail-closed). Manter `validateDpsXmlStructure` apenas como pré-checagem rápida.
3. **Asserção de versão única**: teste automatizado que falha se aparecer `1.00.02`, `leiaute 1.00`, `xsd_pl_nfse_1-00` ou `versao="1.0"` fora de fixtures/arquivos históricos permitidos.
4. **Proibir literais de versão fora de `NFSE_VERSIONS`/manifesto**: lint/regra de revisão para impedir `1.01` hardcoded em builders/schemas; centralizar em constante/manifesto.

### Curto prazo (P1)

5. **Matriz de artefatos vigentes**: criar `docs/estudos/nfse/manifesto-artefatos-vigentes.md` ou JSON versionado com: artefato, versão, data, URL oficial, hash, status (`vigente`, `legado`, `homologacao`), e data de próxima conferência.
6. **Qualificar versões por artefato**: em código/docs, evitar "v1.00" solto. Usar `DPS_XSD v1.01`, `Anexo A v1.00`, `Anexo IV ADN legado v1.00.02` etc.
7. **Snapshot completo por emissão**: persistir `leiauteVersion`, `xsdVersion`, `xsdPackageHash` real, `ntVersion`, `anexoVi/vii`, `fonteOficial`, `capturadoEm` no job/nota; já há parte disso em `emission-service.ts`, falta hash real e prova do pacote.
8. **Guarda de importação**: se houver importação XML, detectar `versao` do DPS/NFSe e classificar como `legado_nao_suportado` quando diferente do conjunto suportado, com mensagem explícita.

### Governança contínua (P2)

9. **Rotina mensal de conferência**: comparar manifesto interno com páginas oficiais "Documentação Atual", "Produção Restrita", "RTC" e "Leiaute e esquemas antigos". Registrar diff e responsável.
10. **Política de transição de leiaute**: definir procedimento para novo XSD/leiaute: adicionar pacote novo, testes golden, suporte dual temporário somente se oficialmente exigido, data de corte, remoção do antigo.
11. **Separar acervo histórico**: manter PDFs/ZIPs antigos apenas em pasta `docs/legado/nfse/` ou referência externa, com README "NÃO USAR PARA IMPLEMENTAÇÃO". Nunca ao lado de schemas ativos.
12. **Alerta de obsolescência**: CI que consulta manifesto local e falha se `capturadoEm`/`proximaConferencia` estiver vencido, forçando revisão humana.

## Conclusão

O MULTI-GOV não apresenta evidência de uso ativo dos leiautes/esquemas antigos da página "julho de 2022 a 28/09/2025". O alinhamento atual está em **1.01**. A principal exposição é **governança de artefatos e validação formal**: sem XSD 1.01 vendorizado e validado com hash real, o sistema depende de checagem estrutural e disciplina humana, o que não é suficiente para um domínio fiscal sensível a versão.

## Fontes

Acesso em 2026-12-03:

1. Portal NFS-e Nacional — Leiaute e esquemas antigos (julho de 2022 a 28/09/2025): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/leiaute-e-esquemas-antigos
2. Portal NFS-e Nacional — Documentação Atual (Produção): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/documentacao-atual
3. Portal NFS-e Nacional — Documentação técnica (índice): https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica

Fontes internas (repositório):

4. `electron/main/nfse/infrastructure/dps-builder.ts` — `NFSE_VERSIONS`, emissão `versao="1.01"`, validação estrutural.
5. `electron/main/nfse/domain/emitir-schema.ts` — `leiauteSchema = z.enum(['1.01'])`.
6. `electron/main/nfse/application/emission-service.ts` — congelamento de versões no snapshot/resposta.
7. `electron/main/nfse/handlers.ts` — exposição de versões NFS-e.
8. `shared/catalogos/catalog-manifest.json` — manifesto de versões/catálogos.
9. `docs/relatorio-auditoria-nfse-2026-12-02.md` — contexto de auditoria interna prévia.
