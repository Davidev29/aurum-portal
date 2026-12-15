# ADR 0015 — Numeração transacional sem reutilização; reemissão = DPS substitutiva + evento 105102

- **Status:** Aceita; arquitetura de emissão superada em parte pelo [ADR 0019](0019-nfse-somente-coleta.md) (coleta)
- **Data:** 02/dez/2026
- **Decisores:** Equipe AurumBit Portal
- **Relacionados:** ADR 0013, 0014

## Contexto

A NFS-e usa série (00001–49999 para aplicativo próprio) + nDPS sequencial. Reemissão fiscal não
pode duplicar ISS nem reutilizar numeração (Decreto 12.955/2026 art. 124 §3º).

## Decisão

1. Tabela `nfse_dps_sequences` com contador atômico `(client_id, serie, ambiente, leiaute)`.
2. Numeração consumida por rejeição fiscal gera gap auditado; nunca reutilizado.
3. Reemissão padrão = substituição fiscal: nova DPS com grupo `subst.chSubstda` + chave da
   original + motivo; evento `105102` vincula/cancela a original; original permanece intacta
   em sua pasta. Respeitar prazo municipal e campos imutáveis (E0050, E0060, E0061).
4. Modo "nova nota independente" só com justificativa, aprovação e auditoria de exceção.
5. Cada nota vai para a pasta da sua própria competência; vínculo é `replaces_note_id`,
   não o filesystem.

## Consequências

- Positiva: conformidade fiscal; rastreabilidade de substituição.
- Negativa: gap de numeração exige auditoria; modo independente requer aprovação.
