# Estilo da Documentação

> **Status:** vivo · **Última revisão:** 15/12/2026 · **Escopo:** todo arquivo Markdown
> versionado do repositório.

Este guia define como a documentação do AurumBit Portal é escrita, classificada e
mantida. Ele existe por uma razão prática: com mais de 150 arquivos Markdown, sem uma
convenção comum o leitor não distingue o que descreve o sistema atual do que registra um
estado passado.

---

## 1. Princípio central: uma verdade por documento

Cada documento tem um único papel, declarado ou evidente pelo contexto:

| Papel | O que faz | Regra |
| --- | --- | --- |
| **Vivo** | Descreve o sistema como ele é hoje. | Atualizado na mesma mudança que altera o comportamento. |
| **Proposta** | Planeja algo que ainda não existe. | Datado e com autoridade explícita; nunca lido como estado atual. |
| **Histórico** | Registra um momento: relatório, evidência, auditoria. | Conteúdo preservado; recebe aviso de que não descreve o presente. |
| **Substituído** | Foi superado por outro documento. | Aponta o sucessor em uma linha, no topo. |

**Regra de ouro:** documento histórico não é reescrito. Corrigir um relatório datado
para "ficar coerente com hoje" falsificaria o registro. Corrige-se o documento vivo; o
histórico ganha um aviso e permanece.

---

## 2. Avisos de status

Logo abaixo do título, em citação, com uma linha em branco antes do conteúdo:

```md
> **Documento histórico.** Registra o estado em 9 de dezembro de 2026. Não descreve
> necessariamente o comportamento atual; consulte [Módulo NFS-e](../knowledge/nfse.md)
> para o presente.
```

```md
> **Substituído.** Superado por [PLANO_V4_WHATSAPP_OFICIAL.md](comunicacao/PLANO_V4_WHATSAPP_OFICIAL.md).
> Mantido como registro da decisão anterior.
```

```md
> **Proposta.** Plano ainda não implementado; o estado atual está em
> [Módulo de comunicação](../knowledge/comunicacao-whatsapp-web.md).
```

Documentos vivos dispensam aviso: o papel é o padrão.

---

## 3. Estrutura canônica

```md
# Título curto

> **Status:** vivo · **Data:** 15/12/2026 · **Público:** desenvolvedores · **Fonte de
> verdade:** `electron/main/...`

Resumo do documento em uma frase.

---

## 1. Primeira seção
```

Regras:

1. **Um único H1**, igual ao nome do arquivo em intenção (não é obrigatório repetir o
   nome exato).
2. **Metadados em citação** quando o documento tem status, data ou escopo que o leitor
   precisa saber antes de confiar no conteúdo.
3. **Resumo em uma frase** antes do primeiro separador.
4. **Seções H2 numeradas** quando houver mais de três.
5. **Sumário** (lista de links) apenas em documentos longos, acima de ~150 linhas.
6. **Referências ao final**, com links relativos, depois de um separador.
7. Não pule níveis de título: H2 dentro de H1, H3 dentro de H2.

---

## 4. Escrita

### 4.1 Voz e tempo

- Voz ativa e presente do indicativo: “o cofre cifra os campos sensíveis”, não “os
  campos sensíveis são cifrados pelo cofre”.
- O sistema é o sujeito, não o autor: “o app valida o PFX”, não “nós validamos o PFX”.
- Nada de futuro prometido como fato: use **implementado**, **proposto** ou **pendente**.

### 4.2 Clareza

- Frases de até ~25 palavras; um parágrafo, uma ideia.
- Sem advérbios de facilidade: “basta”, “simplesmente”, “obviamente” costumam esconder
  uma etapa.
- Sem gerundismo: “o worker executa”, não “o worker está executando”.
- Termo técnico só quando necessário; expanda a sigla na primeira ocorrência.
- Explique o efeito antes do mecanismo: o que o leitor ganha, depois como funciona.

### 4.3 Norma culta

- Acentuação e crase corretas; “a partir de”, “por meio de”, “em vez de”.
- Concordância com siglas femininas quando o núcleo é feminino: “a NFS-e coletada”,
  “a API exposta”.
- Vírgula antes de “mas”, “porém”, “porque” quando inicia oração deslocada.
- Evite cadeias de substantivos (“realização da implementação do processo de
  validação”); prefira verbo: “validar o processo”.

---

## 5. Terminologia canônica

| Termo | Grafia e uso |
| --- | --- |
| NFS-e | Nota Fiscal de Serviço eletrônica. Sempre com hífen e “e” minúsculo. |
| DF-e | Documento Fiscal eletrônico (família NF-e, NFC-e, CT-e, CT-e OS, MDF-e). |
| ADN | Ambiente de Dados Nacional. Expandir na primeira menção. |
| A1 | Certificado digital em arquivo. “certificado A1”, nunca “token A3” como possibilidade. |
| cofre | Componente que cifra segredos. Em prosa, não use “vault”. |
| sessão isolada | Janela `WebContentsView` dedicada a um cliente e certificado. |
| trilha de auditoria | A cadeia encadeada por hash. “Log de auditoria” só para arquivos de log. |
| renderer / main | Processos do Electron; mantidos em inglês por serem nomes do código. |
| e-mail | Com hífen, em minúsculas no meio da frase. |
| mTLS | Autenticação mútua por TLS. Expandir na primeira menção. |
| PAdES-B-T | Perfil de assinatura PDF com carimbo de tempo. Sempre nesta grafia. |
| *opt-in* | Estrangeirismo aceito; em itálico na primeira ocorrência, depois “adesão opcional”. |
| *fail-closed* | Na dúvida, recusar. Em itálico; não traduza na primeira menção. |

---

## 6. Números, datas e unidades

| Tipo | Regra | Exemplo |
| --- | --- | --- |
| Data em prosa e metadados | dia/mês/ano | 15/12/2026 |
| Data em nomes de arquivo e identificadores | ISO 8601 | 2026-12-15 |
| Decimal | vírgula | 4,5:1 de contraste |
| Milhar | ponto | 1.474 testes |
| Número em tabela técnica | formato do código | `180_000` |
| Unidade | espaço antes da sigla | 120 s · 50 MB · 1800 MB |
| Percentual | símbolo colado ao número | 45% |
| Intervalo | meia-risca | 2011–2018 |

---

## 7. Markdown

- Prettier é o árbitro final: rode `npm run format` antes de concluir. O texto é
  rekebrado em 100 colunas; não tente vencer o formatador com quebras manuais.
- Listas com `-`; listas numeradas apenas quando a ordem importa.
- Tabelas sempre com cabeçalho; evite células com mais de 40 caracteres.
- Blocos de código com linguagem: `powershell`, `ts`, `sql`, `md`.
- Caminhos e identificadores em `crase`; comandos em bloco de código.
- Links com texto descritivo: `[ADR 0019](...)`, nunca “clique aqui”.
- Citação só para aviso, decisão ou atenção; nunca para despejar conteúdo longo.
- Sem emoji em documento técnico. O `README.md` é a única exceção: badges e imagem de
  abertura.
- Sem HTML, exceto no `README.md` (logo e badges) e em quebras dentro de tabelas.
- Aspas tipográficas em prosa (“assim”); aspas retas e crases em código.

---

## 8. Codificação e integridade

- UTF-8 sem BOM, LF, uma quebra de linha final.
- Nenhum caractere de substituição (`U+FFFD`) no texto: sinal de encoding quebrado.
- Antes de concluir: `npm run format:check` e uma leitura visual do diff.

---

## 9. Checklist de saída

- [ ] O documento tem um papel claro: vivo, proposta, histórico ou substituído.
- [ ] Se histórico, há aviso no topo e o conteúdo não foi reescrito.
- [ ] Afirmações técnicas conferem com o código ou com um ADR.
- [ ] Siglas expandidas; termos da seção 5 respeitados.
- [ ] Um H1, hierarquia de títulos correta.
- [ ] Links relativos existem.
- [ ] `npm run format:check` passa.
- [ ] Nenhum `U+FFFD` no arquivo.

---

**Referências:** [AGENTS.md](../AGENTS.md) · [Grafo de conhecimento](../knowledge/grafo-de-conhecimento-do-produto.md) ·
[Design system](../DESIGN.md).
