# Relatório — O que hoje impede a emissão da NFS-e

> **Documento histórico.** Registra o estado em 5 de dezembro de 2026. A emissão de NFS-e foi
> descontinuada pelo [ADR 0019](adr/0019-nfse-somente-coleta.md); o módulo hoje faz somente
> coleta. Consulte [Módulo NFS-e](../knowledge/nfse.md) para o presente.

**Data:** 05/12/2026
**O que foi examinado:** todo o módulo de NFS-e do aplicativo (cadastro da empresa, configurações fiscais, tela de emissão, envio ao governo, conferência do documento, certificado, autorização, coleta de notas e acervo de arquivos).
**Como foi apurado:** leitura do programa como ele está hoje (versão `e1034b7`) e execução dos testes locais. Os testes de emissão, de conformidade, de conferência do documento e de coleta passaram — ou seja, as peças isoladas funcionam. O problema está nas ligações entre elas e nas condições exigidas antes do envio.

**Veredito em uma frase:** o aplicativo hoje só "emite" no modo de treino, com número e chave fictícios; nenhuma nota chega ao governo, e dois bloqueios impedem até o treino.

> **Atualização (mesma data):** a estrutura de procuração/autorização foi removida. A emissão passa a ser direta, com o certificado digital do próprio cliente. A causa 2 abaixo deixa de ser bloqueio.

---

## 1. As causas que impedem qualquer emissão, inclusive a de treino

### Causa 1 — A empresa nunca consegue ser habilitada para emitir

**O que deveria acontecer:** ao marcar "Emite NFS-e" no cadastro da empresa, o aplicativo deveria gravar essa permissão.

**O que acontece:** o aplicativo exige que uma segunda pessoa aprove a habilitação, mas a tela não informa quem aprovou. A operação é recusada silenciosamente e a empresa continua sem permissão.

**Consequência:** toda empresa começa sem permissão de emissão. Quando o operador clica em emitir, o programa para com a mensagem "Emissão NFS-e não habilitada para o cliente" antes mesmo de montar a nota. Não há caminho na interface para consertar isso.

**Onde está:** `src/components/clients/client-form.tsx` (ligação do botão), `src/lib/fse-api.ts`, `electron/main/nfse/handlers.ts` (exigência de aprovação).

---

### Causa 2 — Falta a autorização (procuração) e não existe tela para registrá-la

**O que deveria acontecer:** para emitir em nome de uma empresa, o programa exige uma autorização vigente, com data de início e data de fim.

**O que acontece:** essa autorização existe apenas nos testes e em um script de verificação. Não há tela, botão ou comando no aplicativo que permita ao usuário cadastrá-la.

**Consequência:** qualquer emissão é recusada com a mensagem "sem autorização vigente" — mesmo no modo de treino.Este é o bloqueio mais duro: não depende de certificado, de rede nem de configuração; basta ele existir para nada sair.

**Onde está:** `electron/main/nfse/domain/mandate-policy.ts`, `electron/main/nfse/application/emission-service.ts`. Não há registro de autorização na lista de comandos disponíveis para a interface.

---

### Causa 3 — A prévia fiscal rejeita dados corretos por um erro no programa

**O que acontece:** ao pedir a prévia, o programa usa uma conferência de texto escrita de forma errada. Com isso, códigos fiscais preenchidos corretamente são considerados inválidos e a prévia não abre. O botão "Emitir", que usa outra conferência, não é afetado — o operador consegue emitir, mas não consegue conferir antes.

**Consequência:** o usuário perde justamente a etapa de segurança que existe para evitar nota errada.

**Onde está:** `src/app/nfse/emitir/page.tsx` (função de prévia).

---

## 2. As causas que impedem a emissão real (a que chega ao governo)

### Causa 4 — O envio ao governo vem desligado, e o "teste de conexão" engana

**O que acontece:** a ligação com o site do governo vem desligada por padrão. Enquanto está desligada, o programa responde como se tivesse enviado: devolve número de protocolo e chave fictícios, marcados como simulados. O teste de conexão também responde "sucesso" nesse modo, sem ter conversado com ninguém.

**Consequência:** a tela pode mostrar que a nota foi concluída, mas ela nunca existiu no governo. Não há aviso Visual forte o suficiente para impedir que o operador a trate como válida.

**Onde está:** `shared/settings.ts` (configuração desligada por padrão), `electron/main/nfse/infrastructure/sefin-adapter.ts` (resposta ficcional), `electron/main/nfse/handlers.ts` (teste de conexão).

---

### Causa 5 — Mesmo ligando o envio real, a conferência do documento trava no aplicativo instalado

**O que deveria acontecer:** antes de enviar, o programa deve comparar o documento da nota com o modelo oficial e só enviar se estiver conforme.

**O que acontece:** essa conferência funciona no computador de desenvolvimento, mas depende de um programa auxiliar instalado na máquina e de arquivos de modelo que não entram no pacote instalado do aplicativo. No aplicativo instalado, a conferência não encontra o que precisa.

**Consequência:** ao ligar o envio real, o programa entra em modo rigoroso e bloqueia a emissão antes de falar com o governo. No modo de treino ele apenas registra um aviso — por isso o problema passa despercebido nos testes.

**Onde está:** `electron/main/nfse/infrastructure/xsd-validator.ts`, `electron/main/nfse/application/emission-service.ts`, `electron-builder.yml`.

---

### Causa 6 — A tela não deixa escolher o ambiente: toda nota sai como teste

**O que acontece:** a tela de emissão não envia o campo "ambiente". O programa então usa sempre o ambiente de teste, mesmo que as chaves de produção estejam ligadas. O selo exibido na tela é calculado a partir dessas chaves e pode mostrar "Produção" enquanto as notas saem como teste.

**Consequência:** não há como emitir em produção pela interface. Pior: o operador pode acreditar que emitiu em produção quando não emitiu.

**Onde está:** `src/app/nfse/emitir/page.tsx` (dados enviados), `electron/main/nfse/domain/emitir-schema.ts` (valor padrão), `electron/main/nfse/handlers.ts` (selo de ambiente).

---

### Causa 7 — O certificado é escolhido sozinho e precisa ser importado com senha

**O que acontece:** a emissão exige um certificado digital vinculado à empresa. A tela não oferece uma lista para o operador escolher — o programa pega o primeiro que achar. Para envio real, o certificado precisa ser importado como arquivo com senha e guardado no cofre do aplicativo; certificados que já estão no Windows não servem.

**Consequência:** se não houver certificado importado e vinculado, a emissão para. E, quando há mais de um, o operador não tem controle sobre qual será usado. O diagnóstico do programa classifica a falta de certificado como aviso, não como bloqueio — outro sinal enganoso de prontidão.

**Onde está:** `electron/main/nfse/application/emission-service.ts`, `electron/main/nfse/infrastructure/sefin-adapter.ts`, `src/components/certificates/`, `electron/main/nfse/handlers.ts` (diagnóstico).

---

## 3. Por que "parametrizar completamente" ainda não é possível

Mesmo depois de resolvidos os bloqueios acima, vários dados que o usuário preenche não chegam à nota:

- **O percentual do ISS é digitado à mão.** O aplicativo já sabe consultar o percentual no site do governo, mas essa consulta não é usada na emissão: a tela não pede o mês nem o código do serviço, e o resultado não aparece em lugar nenhum. Quem decide o valor é o operador.
- **Campos do cadastro fiscal são ignorados.** Anexo do Simples, faixa, parcela deduzida, Fator R, percentuais de IBS/CBS e o endereço do prestador são coletados, mas não entram no documento enviado.
- **Não há campo para "optante do Simples/MEI" nem para regime especial.** O programa assume um valor fixo no documento; se a empresa for isenta ou imune, não há como corrigir pela tela.
- **Tomador do exterior é inutilizável.** O cadastro aceita o tipo, mas não pede o número de identificação estrangeiro nem o país; na emissão, esse tomador vira "não identificado".
- **Um código fiscal municipal é texto livre.** Não há lista oficial para sugerir nem conferência.
- **A série não tem configuração central.** É digitada nota por nota, e o contador local começa do número 1 até que o programa consiga se alinhar ao governo.
- **CNPJ com letras perde as letras.** A tela remove tudo que não é número antes de enviar, apagando uma parte válida do documento.

**Onde está:** `electron/main/nfse/application/parametrizacao-service.ts` (consulta pronta, mas não ligada), `src/app/nfse/emitir/page.tsx`, `src/components/clients/client-form.tsx`, `src/components/nfse/tomador-form-dialog.tsx`, `src/components/nfse/profile-form-dialog.tsx`.

**Em resumo:** o que funciona de ponta a ponta é CNPJ/razão social, código do município e UF (com bloqueio se faltar), regime básico, percentual digitado, códigos fiscais do perfil com versão por mês, tomador pessoa física/jurídica e série por nota. Todo o resto é cadastro sem efeito na emissão.

---

## 4. Por que a coleta de NFS-e não coleta

A aba "Entradas" existe e permite importar arquivos e listar o que foi importado. Mas o que deveria buscar as notas no governo não funciona:

- **O botão "Buscar na SEFIN" sempre retorna zero notas** no estado atual, porque a busca roda em modo simulado e a tela não permite informar certificado nem ambiente.
- **O endereço usado na busca não está confirmado na documentação oficial.** O caminho correto, usado para receber notas de terceiros, não foi implementado.
- **A importação aceita qualquer arquivo com 44 números** como "nota coletada", sem conferir se o documento é válido, se a assinatura é verdadeira ou se a nota pertence à empresa. Isso pode encher o acervo com notas que não existem.
- **A situação da nota coletada nunca é atualizada.** Se a nota for cancelada ou substituída no governo, o acervo local não fica sabendo.
- **Não há tela de detalhe nem edição** de quem emitiu, do valor ou da situação.
- **A pasta de arquivos não vem configurada.** Por padrão, o aplicativo não guarda o documento em disco — fica só o registro no banco.

**Onde está:** `electron/main/nfse/application/tomadas-service.ts`, `electron/main/nfse/infrastructure/sefin-adapter.ts`, `src/app/nfse/painel/page.tsx`, `shared/settings.ts`.

---

## 5. O que já está pronto (para não descartar o que foi feito)

Estes pontos foram confirmados por leitura de código e testes passando:

- O documento da nota é montado com os grupos exigidos pelo modelo atual e passa pela conferência oficial no computador de desenvolvimento.
- A assinatura digital real está implementada e se verifica sozinha quando há certificado importado.
- A conexão segura com certificado está implementada; falta só ser ligada e ter o certificado certo.
- A consulta ao percentual municipal está implementada; falta ser ligada à emissão.
- Não há duplicidade de número quando a mesma intenção é reenviada: o programa reaproveita o mesmo registro.
- A guarda do documento em disco, quando há pasta configurada, grava o arquivo e confere a integridade.

---

## 6. Ordem recomendada de correção

1. **Consertar a habilitação da empresa** (falta a aprovação na tela) — sem isso nada começa.
2. **Criar a tela de autorização/procuração** com data de início e fim — destrava o treino e a real.
3. **Colocar a conferência oficial dentro do aplicativo instalado** e avisar ou bloquear com clareza quando ela não estiver disponível.
4. **Permitir escolher certificado e ambiente na tela de emissão**, com selo que reflita o que será enviado de fato.
5. **Fazer o percentual do ISS vir da consulta ao governo**, com a fonte e a data exibidas.
6. **Corrigir a prévia e a leitura de CNPJ com letras.**
7. **Trocar a busca de notas pelo caminho oficial de recebimento e validar o que é importado.**
8. **Configurar a pasta de arquivos por padrão**, para que nenhuma nota fique sem prova em disco.

**Critério de pronto:** uma nota emitida pela tela, em ambiente real, com chave devolvida pelo governo, sem marca de simulação, com documento conferido, percentual com fonte conhecida, arquivo guardado e situação atualizada na consulta.
