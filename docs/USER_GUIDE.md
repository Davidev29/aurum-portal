# Guia do usuário

Este guia cobre o uso diário do AurumBit Portal 0.1.x em Windows 10/11. Para instalação, build e diagnóstico, consulte o [README](../README.md) e o [SPIKE_GO_NO_GO](SPIKE_GO_NO_GO.md).

## 1. Antes de começar

### Requisitos

- Windows 10 ou 11, x64.
- Perfil Windows dedicado, com senha forte e bloqueio de tela.
- Certificado digital **A1** em `.pfx` ou `.p12`, válido e com chave privada.
- Autorização do titular para tratar os dados e usar o certificado.
- Acesso aos portais que serão abertos.

### O que o aplicativo não faz

- Não suporta A3, token, smart card ou PIN.
- Não sincroniza dados com nuvem.
- Não faz backup automático.
- Não gerencia certificados fora de `Cert:\CurrentUser\My`.
- Não substitui o site oficial do portal nem valida juridicamente um certificado.

### Primeiro uso

1. Abra o AurumBit Portal.
2. Confira se o cofre abriu. Se o `safeStorage/DPAPI` estiver indisponível, o aplicativo encerra para proteger os dados.
3. Abra **Configurações** e revise os tempos de revelação/cópia, o limite de sessões e o comportamento ao fechar.
4. Cadastre um cliente.
5. Importe ou vincule um certificado A1.
6. Cadastre uma credencial, se o portal usar senha.
7. Abra o portal em **Acessos**.

## 2. Visão geral da interface

| área | Para que serve |
| --- | --- |
| **Acessos** | Catálogo de portais, abertura de sessões, sessões abertas e certificados a vencer. |
| **Clientes** | Cadastro dos titulares, consentimento, tags, arquivamento, credenciais por cliente e exportação CSV. |
| **Obrigações** | Calendário do mês com baixa de entregas por cliente, catálogo de obrigações recorrentes, matriz cliente × obrigação, grupos reutilizáveis e avisos de vencimento. |
| **Certificados** | Importação PFX, leitura do Windows, vínculo, teste, backup e remoção. |
| **Assinatura digital** | Assinatura PAdES-B-T de PDFs com certificado A1 do cofre. |
| **E-mail** | Caixa de entrada, envio, contas, comunicados e rotinas. |
| **Central de notas fiscais** | Consulta do acervo DF-e e NFS-e coletado (quando o módulo está ligado). |
| **Sessões** | Lista, foco e encerramento das janelas abertas. |
| **Auditoria** | Consulta e exportação dos eventos. |
| **Configurações** | Preferências locais, informações do sistema, logs e atualização. |
| **Arquivos** | Armazenamento por cliente e automação documental (aparece quando o módulo está ligado). |

A interface atual não expõe um botão de bloqueio manual: a proteção continua sendo a conta do Windows. Para fechar as janelas de portal, use a tela **Sessões**.

## 3. Clientes

### Cadastrar

1. Abra **Clientes** e clique em **Novo cliente**.
2. Escolha **Pessoa jurídica** ou **Pessoa física**.
3. Informe razão social/nome completo e CPF/CNPJ. O documento é validado localmente.
4. Em Pessoa jurídica, clique em **Buscar dados**: a Brasil API preenche razão social, contato e endereço (CEP, logradouro, número, complemento, bairro, município, código IBGE e UF). A **UF** é o estado que o módulo fiscal usa para escolher o portal estadual na coleta das notas de saída.
5. Preencha e-mail, telefone, tags e observações, se necessário.
6. Marque a declaração de autorização do titular (LGPD).
7. Clique em **Cadastrar cliente**.

O CPF/CNPJ é único. Se precisar corrigir um documento, edite o cadastro; não crie duplicata.

### Editar, arquivar e exportar

- **Editar:** abra o cliente e altere os campos.
- **Arquivar:** remove o cliente das listas ativas e impede novas sessões. O histórico permanece.
- **Restaurar:** reativa um cliente arquivado.
- **Exportar CSV:** disponível na lista de clientes; o arquivo é gravado com BOM para abrir corretamente no Excel.

Antes de arquivar, feche as sessões e avalie se o certificado deve ser removido do Windows.

### Sócios (PF dentro de uma empresa)

Na lista de clientes, a coluna **Sócios** existe para empresas (PJ). Clique em **Vincular** para abrir o modal da empresa e marcar a flag **Vincular sócio**:

- se o sócio já tiver certificado A1 de pessoa física no cofre, escolha o certificado na lista — nome e CPF são preenchidos automaticamente e o A1 passa a atender a empresa;
- se não houver certificado, informe **Nome** e **CPF** e confirme a autorização do titular.

O CPF vinculado deixa de aparecer na listagem principal e passa a viver dentro do modal da empresa. Ao importar futuramente um A1 com esse mesmo CPF, o certificado é vinculado à empresa automaticamente. Para devolver o CPF à listagem principal, use **Desvincular sócio** no modal.

## 4. Certificados A1

### Formas de importação

| Origem | Quando usar | O que acontece |
| --- | --- | --- |
| **Importar PFX** | Você tem o arquivo `.pfx`/`.p12` e a senha. | O PFX e a senha são cifrados no cofre; opcionalmente o certificado é instalado em `Cert:\CurrentUser\My`. |
| **Importar do Windows** | O certificado já está instalado no perfil. | O aplicativo lê os certificados com chave privada e cria o registro no cofre, sem copiar o PFX. |

### Importar PFX

1. Abra **Certificados** e clique em **Importar PFX**.
2. Selecione um ou mais arquivos `.pfx`/`.p12` (máximo de 20 MB por arquivo).
3. Informe a senha. Marque **Usar a mesma senha para todos os arquivos** se for o caso.
4. Escolha um cliente ou deixe **Detectar automaticamente pelo documento**.
5. Decida se deseja **instalar no repositório do Windows** em `Cert:\CurrentUser\My`.
6. Marque a confirmação de autorização do titular quando houver vínculo com cliente.
7. Revise o resultado: sucesso, duplicado, vencido ou erro.

Um arquivo inválido não interrompe os demais. Duplicatas são identificadas pelo thumbprint SHA-256 e podem atualizar o vínculo com o cliente.

> **Atenção:** o texto da interface menciona “chave não exportável”, mas a instalação usa `Import-PfxCertificate` sem fixar essa propriedade. Não trate a chave como necessariamente não exportável. Proteja o PFX original e o perfil Windows.

### Importar do Windows

1. Clique em **Importar do Windows**.
2. Selecione um ou mais certificados com chave privada.
3. Escolha o cliente e confirme a autorização.
4. Clique em **Importar**.

Certificados sem chave privada não aparecem. A lista mostra titular, emissor, validade e se o certificado já foi importado.

### Vincular a um cliente

Um certificado pode atender mais de um cliente, desde que haja autorização para cada vínculo.

1. Na lista de certificados, clique no ícone de vínculo.
2. Escolha o cliente.
3. Confirme a autorização.
4. Salve.

Sem vínculo, o certificado não pode ser usado em sessões. O aplicativo não usa um “cliente atual” global.

### Testar a injeção mTLS

O teste sobe um servidor HTTPS efêmero em `127.0.0.1` que exige certificado de cliente e verifica qual certificado o Windows apresentou.

1. Instale o certificado no Windows.
2. Clique no ícone de tubo de ensaio.
3. Confira se o thumbprint apresentado é igual ao esperado.

O teste valida a instalação, a chave privada e a capacidade do Chromium/Windows de apresentar o certificado. Ele **não** valida a cadeia ICP-Brasil ativamente, **não** garante que um portal real aceite o certificado e **não** substitui um teste no ambiente oficial.

### Instalar, remover e fazer backup

- **Instalar no Windows:** usa o PFX do cofre e instala em `Cert:\CurrentUser\My`; não exige administrador.
- **Remover do Windows:** exige digitar `REMOVER` e falha se o certificado estiver em uso por uma sessão aberta. Remove apenas a cópia do repositório do usuário; o registro no cofre permanece.
- **Backup criptografado:** exporta o PFX protegido por frase-senha de pelo menos 12 caracteres. Guarde a frase separadamente. Sem ela, o backup é irrecuperável.

### Status exibidos

| Status | Significado | Ação sugerida |
| --- | --- | --- |
| **Válido** | Dentro da validade e instalado quando necessário. | Nenhuma. |
| **A vencer** | Faltam 30 dias ou menos para o **vencimento efetivo**, ou seja, a data final do último certificado válido da cadeia de renovação (do mesmo CPF/CNPJ). | Planeje a renovação. |
| **Vencido** | A validade passou. | Não autentica; importe o certificado renovado. |
| **Somente no cofre** | PFX importado, mas não instalado no Windows. | Instale antes de abrir sessão por certificado. |
| **Ausente no Windows** | O certificado sumiu do repositório. | Reinstale ou importe novamente. |
| **Cadeia incompleta** | Status reservado no modelo e no filtro; a versão 0.1.x não calcula a cadeia automaticamente. | Se o portal recusar por cadeia, instale a cadeia ICP-Brasil no Windows e repita o teste. |

## 5. Credenciais

### Cadastrar

1. Abra **Clientes**, entre no cliente e, na aba **Credenciais**, clique em **Nova credencial**.
2. Confirme o cliente e escolha o serviço.
3. Informe um rótulo (por exemplo, “Matriz”, “Filial SP”).
4. Selecione o tipo de usuário: CPF, CNPJ, e-mail ou outro.
5. Informe a legenda e o valor de usuário e de senha. A legenda é o texto que aparece ao lado do campo no portal (por exemplo, “Usuário”, “Senha”).
6. Marque **Padrão** se esta for a credencial preferida daquele cliente/serviço.
7. Salve.

A senha é cifrada com AES-256-GCM e não é gravada em texto claro no banco.

### Revelar e copiar

- **Revelar** mostra a senha por tempo limitado (`passwordRevealSeconds`, padrão 12 s). Ao expirar, a interface deve ocultá-la novamente.
- **Copiar** grava a senha na área de transferência e agenda a limpeza (`clipboardClearSeconds`, padrão 30 s). A limpeza só ocorre se o conteúdo ainda for o valor copiado.
- Cópias feitas manualmente, por menu de contexto ou dentro de um formulário podem não seguir essa limpeza. Apague a área de transferência ao terminar.

Revelação e cópia são registradas na auditoria sem o valor da senha.

### Gerar senha

O botão de geração cria uma senha de 24 caracteres com maiúsculas, minúsculas, números e símbolos. Você pode editar antes de salvar. A força é exibida no formulário, mas não impede o salvamento.

### Reutilização

O aplicativo calcula uma impressão digital HMAC da senha para sinalizar reutilização entre credenciais. O valor não permite recuperar a senha e não é um hash global.

## 6. Acessos (portais)

A tela **Acessos** é o catálogo de portais: cadastro, gestão e abertura de sessões acontecem nela.

### Serviços embutidos

| Serviço | Categoria | Métodos |
| --- | --- | --- |
| gov.br | Governo Federal | Certificado e senha |
| Redesim | Governo Federal | Certificado e senha |
| e-CAC | Governo Federal | Certificado e senha |
| JUcec-CE | Governo Estadual | Certificado e senha |
| Pendências CNPJ | Governo Federal | Certificado e senha |
| FGTS Digital | Governo Federal | Certificado e senha |
| eSocial | Governo Federal | Certificado e senha |
| DTE Trabalhista | Governo Federal | Certificado e senha |
| SIGA SEFAZ-CE | Governo Estadual | Certificado e senha |
| Simples Nacional | Governo Federal | Certificado e senha |
| Registrato | Governo Federal | Certificado e senha |
| DTE SEFAZ-CE | Governo Estadual | Certificado e senha |
| Paracuru — SpeedGov (ISS/NFS-e) | Prefeituras | Senha |

Os serviços embutidos podem ser restaurados na própria tela de Acessos (**Restaurar nativos**). As automações de login são assistidas: nos serviços de senha gerados pelo cadastro, o aplicativo preenche usuário e senha e clica em Entrar por padrão ("Entrar sozinho") — desligue no cadastro do serviço para revisar o preenchimento antes de enviar.

### Criar acesso personalizado

O cadastro de um novo acesso pede apenas duas informações e uma escolha — nada técnico. A automação de login é configurada sozinha.

1. Em **Acessos**, clique em **Novo acesso**.
2. Informe o **nome do site** (como você se refere a ele, por exemplo "SEFAZ da empresa").
3. Informe o **endereço do site** (por exemplo `portal.sefaz.gov.br` — o `https://` é adicionado automaticamente quando você não digita).
4. Escolha **Como você entra nesse site?**:
   - **Certificado digital** — A1 via Windows;
   - **Login e senha** — o aplicativo preenche usuário e senha, você clica em Entrar;
   - **Os dois** — escolha na hora de abrir o portal.
5. Clique em **Salvar e continuar**. O assistente oferece em seguida ensinar o caminho de login ao robô (**Ensinar agora**) ou pular por enquanto.

O que acontece por baixo dos panos:

- o endereço é validado (HTTPS) e o nome do site ganha um identificador interno automático;
- o endereço sem protocolo recebe `https://` sozinho e **parâmetros de sessão voláteis são removidos** (`cid`, `session_code`, `tab_id`, `authorization_id` etc. — códigos que mudam a cada acesso e invalidariam o portal no dia seguinte);
- a allowlist de domínios do serviço é derivada do próprio endereço (host, domínio pai e, para sites `.gov.br`, os domínios de identidade gov.br);
- a logomarca é buscada do site automaticamente;
- a **automação de login é gerada automaticamente**:
  - sites com botão de entrada (ex.: portais municipais como o ISS Fortaleza, com "Fazer login" — Keycloak/SSO) são conduzidos por um **fluxo agêntico**: o app observa a tela (o que existe, onde está), decide a ação certa (clicar em "Fazer login", preencher CPF, avançar, preencher senha e clicar em Entrar) e repete o ciclo até o portal autenticar — tudo local, sem IA externa, sem nunca enviar o conteúdo da página para fora;
  - sites do governo com login único gov.br seguem o fluxo certificado validado (interstitial — SSO);
  - nenhum seletor precisa ser configurado: o preenchimento inspeciona o formulário da própria página no momento da abertura.
- se quiser revisar antes de enviar, abra o serviço — **Editar** — **Opções avançadas** — desligue **Entrar sozinho**;
- na primeira abertura e nos logins seguintes, o aplicativo monitora a sessão e marca a automação como ativa (ou com falha, se o site mudar);
- durante a automação o portal fica oculto e a tela de sessão exibe a animação de boot ("Entrando no …") — se for preciso intervir (captcha/2FA) ou se algo falhar, o portal é revelado (ou você clica em "Abrir o portal mesmo assim").

Se o site do governo tiver SSO em outro domínio, tudo continua automático: a navegação para qualquer `.gov.br` é aceita automaticamente.

Ajustes finos (opções técnicas — normalmente não são necessários):

1. Clique no serviço — **Editar** — **Opções avançadas**.
2. Lá ficam o identificador interno, a categoria, a allowlist, o método padrão, notas, ativo/favorito e a seção **Automação deste serviço**:
   - **Testar lado do site** — confere se o site responde;
   - **Regenerar automação** — recria a automação a partir do cadastro atual (útil se o site mudou);
   - **Entrar sozinho** — o aplicativo clica em Entrar após preencher CPF/senha (desligado, você clica para finalizar, mais seguro);
   - **Buscar logomarca** — carrega o favicon do domínio;
   - **Editor de receita (JSON)** — edição técnica da receita de preenchimento (para quem conhece seletores);
3. Duplicar um serviço também copia a automação para a cópia.

Regras importantes:

- A allowlist aceita domínios exatos e curingas (`*.exemplo.com.br`).
- Navegações e redirecionamentos para fora da allowlist são bloqueados (hosts `.gov.br` são sempre aceitos).
- Um domínio sem curinga cobre apenas o host exato; para subdomínios, use `*.exemplo.com.br`.
- O serviço pode ser desabilitado, favoritado, duplicado ou excluído.

## 7. Abrir uma sessão

1. Em **Acessos**, localize o portal e clique em **Abrir portal** no cartão.
2. Se o portal aceitar os dois métodos, escolha **Certificado A1** ou **Login e senha**.
3. Selecione o cliente e o certificado vinculado (ou a credencial).
4. Marque **Abrir nova sessão mesmo que já exista uma igual** apenas se quiser ignorar a sessão existente.
5. Confirme em **Abrir portal**.

O aplicativo:

- valida o vínculo e o status do certificado;
- instala o PFX no Windows se necessário;
- cria uma partição isolada por cliente e certificado;
- abre o portal em uma janela própria;
- no handshake TLS, apresenta somente o certificado daquela sessão, e apenas para domínios permitidos.

Se o portal não oferecer o certificado, a autenticação é cancelada e o erro é auditado. Verifique instalação, cadeia, validade e se o portal aceita A1.

Se a sessão exibir **“O portal tentou autenticar em um dominio fora da allowlist”**, o portal pediu o certificado em um endereço que não é `.gov.br` e não está na allowlist do serviço. Portais válidos do governo autenticam em subdomínios de `.gov.br` (por exemplo, `certificado.sso.acesso.gov.br`) e são aceitos automaticamente. Se isso acontecer mesmo assim, anote o domínio exibido na auditoria (evento `certificate.not_offered`) e relate o problema. Para um portal próprio hospedado fora de `.gov.br`, edite o serviço e inclua o domínio de SSO na allowlist (por exemplo, `*.empresa.com.br`).

Certificados de cliente nunca são enviados por conexão sem criptografia (**HTTPS**); se a página estiver em `http://`, o certificado não é apresentado.

### Por senha

1. Escolha o método **Login e senha**.
2. Selecione o cliente e a credencial.
3. Abra o portal.

A automação pode preencher usuário e senha. O envio é sempre manual; captcha, MFA e confirmações continuam sob controle do usuário. Portais adicionados em **Novo acesso** recebem a automação automaticamente; se o site mudar, use **Regenerar automação** em Opções avançadas.

### Reutilização de sessão

Uma sessão existente é focada quando cliente, serviço, método e certificado/credencial coincidem. Para abrir outra, marque **Abrir nova sessão mesmo que já exista uma igual**.

### Janela da sessão

- A barra superior identifica cliente, serviço, método e certificado.
- Há controles de navegação, recarregar, parar, zoom e abrir no navegador externo.
- O conteúdo remoto roda em `WebContentsView` isolado, sem Node.js e sem acesso ao IPC da UI.
- Popups de OAuth herdam a mesma partição e o contexto de certificado.
- Downloads de executáveis e scripts perigosos são cancelados. Outros downloads vão para a pasta padrão de Downloads.
- Links externos saem da sessão e abrem no navegador padrão, com confirmação quando configurado.
- Fechar a janela encerra a sessão, mas **não apaga** cookies e storage da partição persistente.

### Limite de sessões

O padrão é 20 sessões simultâneas, configurável entre 2 e 40. Ao atingir o limite, feche uma sessão ou aumente o valor em Configurações.

## 8. Sessões abertas

A tela **Sessões** mostra cliente, serviço, método, certificado, URL, status e tempo. Use:

- **Focar** para trazer a janela para frente;
- **Encerrar** para fechar a sessão e registrar o evento.

Encerrar não limpa a partição. Para remover cookies/storage, é necessário limpar a pasta de dados ou a partição correspondente fora do aplicativo; não há botão de limpeza por sessão nesta versão.

## 9. Auditoria

A tela **Auditoria** permite filtrar por tipo, entidade e período. Cada evento mostra data, tipo, entidade, id e metadados redigidos.

Eventos comuns:

- `client.created`, `client.updated`, `client.archived`, `client.consent_recorded`;
- `certificate.imported`, `certificate.installed`, `certificate.removed`, `certificate.linked`;
- `certificate.selected`, `certificate.not_offered`, `certificate.test_completed`;
- `credential.created`, `credential.revealed`, `credential.copied`;
- `session.opened`, `session.closed`, `session.auth_detected`;
- `settings.updated`, `audit.exported`, `app.locked`.

Exporte em CSV ou JSON. O arquivo é gravado no local escolhido e o evento de exportação também é auditado.

> A configuração `retainAuditDays` existe, mas a versão 0.1.x **não purga** eventos automaticamente. A retenção efetiva depende de intervenção manual ou remoção da pasta de dados.

### Arquivos gerados

A aba **Arquivos gerados** rastreia todas as saídas do aplicativo: relatórios PDF timbrados e listagens CSV/JSON. Cada saída recebe um código de rastreio `PV-AAAAMM-XXXXXXXX-DD` — o mesmo gravado no código de barras/QR do PDF — e uma cópia fica no módulo **Arquivos** (pasta `_gerados`) ou no diretório local do aplicativo quando o módulo não está configurado.

Use a barra de pesquisa para localizar pelo código completo ou por trecho dele, pelo título ou pelo nome do arquivo. Filtre também por tipo (PDF/CSV/JSON) e período. O ícone de pasta abre o local do arquivo no Explorador; a linha mostra o hash SHA-256 e a origem da exportação. O quadro do título dos PDFs não repete mais o código, que permanece no barcode e no rodapé.

## 10. Configurações

| Opção | Padrão | Efeito |
| --- | --- | --- |
| Tema | Seguir o Windows | Aparência clara, escura ou do sistema. |
| Mascarar senhas | Ativado | Exibe bullets até revelação explícita. |
| Ocultar senha revelada em | 12 s | Tempo de exibição da senha. |
| Limpar área de transferência em | 30 s | Tempo de limpeza após cópia. |
| Confirmar abertura de link externo | Ativado | Pede confirmação antes de sair para o navegador. |
| Limite de sessões simultâneas | 20 | Entre 2 e 40. |
| Bloquear após inatividade | 0 (desativado) | Preferência armazenada; **não há bloqueio automático implementado** nesta versão. |
| Ao fechar a última janela | Perguntar | Pergunta ou encerra direto. |
| Retenção da auditoria | 365 dias | Preferência armazenada; **não há purga automática**. |
| Consultar dados publicos de CNPJ | Desativado | Se ativado, importa certificados CNPJ consultando brasilapi.com.br para preencher a razão social; do contrário, usa o nome do titular do certificado. |

A tela **Sobre e diagnóstico** mostra versão, Electron, Chromium, Node, plataforma, caminho do banco, tamanho, pasta de logs, contagem de auditoria e disponibilidade do `safeStorage/DPAPI`.

## 11. Obrigações

O módulo **Obrigações** controla rotinas recorrentes por cliente (SPED, DCTF, FGTS, eSocial etc.), com avisos de vencimento na **central de avisos** (sino no topo da janela, ao lado da contagem de sessões).

### Visão do mês (calendário e baixas)

A aba padrão do módulo, **Obrigações**, mostra o **mês do vencimento** (o calendário é organizado pela data de entrega):

- **À esquerda**, a lista de empresas em ordem alfabética (com busca). Ao expandir uma empresa (dropdown), aparecem as obrigações vinculadas dela no mês, com as datas de vencimento e a situação (**Pendente**, **Vence hoje**, **Atrasada**, **Entregue**).
- **À direita**, o calendário do mês. Cada dia com obrigações mostra um número (quantidade de obrigações a vencer). O dia fica **verde** quando todas foram baixadas, **amarelo** quando há pendências e **vermelho** quando há atrasadas; bolinhas e cores seguem a legenda do rodapé do calendário.
- **Clique em qualquer dia** para abrir o modal. Sem vencimentos, ele mostra "Tudo tranquilo neste dia" — e, se for feriado, o nome dele com ícone e cor próprios. Com vencimentos, mostra as empresas que devem entregar e permite marcar o **check** de cada baixa (ou desmarcar). Feriados cadastrados aparecem no dia com o ícone e a cor escolhidos, e o modal oferece **Adicionar feriado** direto a partir do calendário.
- Use as setas para navegar entre os meses e **Hoje** para voltar ao mês atual.

**Competência × vencimento:** a competência do documento é o **mês de referência** (ex.: `11/2026`) e a entrega/baixa acontece **sempre no mês seguinte** (ex.: `12/2026`). O calendário mostra o mês do vencimento; ao abrir os documentos de um dia, o painel consulta a competência de referência (mês anterior). **Competência do vínculo:** um vínculo novo vale a partir da data de início. Se o vencimento do dia/mês já passou pela data de início do vínculo, a obrigação só conta a partir do mês seguinte (nunca “nasce atrasada”). Obrigações **eventuais** não têm vencimento e, por isso, não recebem baixa.

### Catálogo (departamentos e obrigações)

1. Abra **Obrigações → Departamentos** e cadastre as áreas (Fiscal, Trabalhista, Contábil…). Um departamento com obrigações vinculadas não pode ser excluído — inative-o.
2. Em **Obrigações → Catálogo**, cadastre cada rotina com nome, sigla (única por departamento), departamento, recorrência e regra de vencimento:
   - **Dia fixo do mês** (1–31) — em mês curto, vence no último dia;
   - **N-ésimo dia útil do mês** — desconsidera fins de semana e feriados (nacionais + extras de Configurações);
   - **Antecedência do aviso** — quantos dias antes do vencimento o aviso aparece na central.
3. Recorrências: mensal, bimestral, trimestral, semestral, anual (com mês de referência) e eventual (sem aviso automático).

### Matriz Clientes × Obrigações

- **Linhas**: clientes ativos; **colunas**: obrigações ativas (sigla). Passe o mouse sobre a sigla para ver nome completo e departamento.
- **Filtros**: departamentos (marque/desmarque vários), busca de cliente, grupo de obrigações e status do vínculo.
- Clique na célula para vincular; para desvincular, confirme — o vínculo fica **inativo** (histórico preservado). As ações de cada cliente (copiar/colar vínculos, **Gerenciar vínculos**, abrir ficha) aparecem **abaixo do nome do cliente** ao passar o mouse (ou ao focar com Tab). Em **Gerenciar vínculos** também se editam data de início/fim.

### Copiar e colar vínculos entre clientes

1. Passe o mouse sobre a linha de um cliente e clique em **Copiar vínculos** (ícone de cópia). O conteúdo fica só na memória de sessão.
2. Passe o mouse sobre outro cliente e clique em **Colar vínculos**: o sistema cria vínculos individuais, ignora os que já existem e informa o resumo (“X copiados, Y já existiam”). Reaplicar um vínculo inativo o reativa.

### Grupos de obrigações

Em **Obrigações → Grupos**, monte templates (ex.: “Lucro Presumido”) selecionando obrigações por checkbox. **Aplicar a clientes…** gera vínculos individuais por cliente — nunca um vínculo compartilhado. Vínculos já existentes são ignorados; inativos são reativados.

### Avisos de vencimento

O aplicativo confere diariamente (ao abrir e a cada 6 horas enquanto aberto) quais obrigações vencem na antecedência configurada e deposita o aviso na **central de avisos**. Não há e-mail nem usuários: o aviso é in-app, destinado ao operador. Clique em um aviso para marcá-lo como lido. Competências anteriores à criação do vínculo não geram aviso.

### Feriados

Em **Configurações → Feriados e dias não úteis**, adicione feriados municipais/estaduais escolhendo **ícone e cor** próprios (bandeira, bolo, igreja, palmeira…) — eles aparecem assim no calendário de Obrigações. Os nacionais (incluindo Carnaval, Sexta-feira da Paixão e Corpus Christi) são calculados automaticamente. Todos valem para o cálculo do N-ésimo dia útil. Também é possível cadastrar um feriado diretamente pelo **modal de um dia** no calendário ("Adicionar feriado"), com os mesmos seletores.


## 11.1 Arquivos e automação documental (ligado por padrão)

O item **Arquivos** aparece no menu **Trabalho** somente quando a feature flag está ligada em Configurações. Primeiro uso:

1. Escolha **Validar e salvar diretório**. O aplicativo cria e remove um arquivo temporário para provar permissão de escrita; nada é movido. UNC, unidades de rede e junções são recusados.
2. Em **Novo modelo**, importe um PDF/PNG de exemplo e arraste sobre a página para marcar âncoras. A região vai de um caractere à página inteira; você pode sobrepor âncoras, redimensionar pelas alças e desligar o snap. A prévia ao vivo mostra o que será lido antes de salvar.
3. Ao anexar um documento a uma obrigação, o sistema faz **dry-run**: mostra origem, destino, competência, confiança e avisos. Nada é movido até você confirmar. Limite por arquivo: **50 MB**.
4. A confirmação grava em `<raiz>/<Cliente>/<Obrigação>/` com o nome `<Obrigação> - MM.AAAA.ext` no disco; rótulo lógico `<Obrigação> -> MM.AAAA.ext` no banco/UI. Colisões recebem ` (2)`, ` (3)`… — nunca sobrescreve. **Desfazer** funciona por 5 minutos.
5. Na visão mensal de Obrigações, o painel **Documentos** separa **Prontos para protocolar** de **Atenção necessária**. O painel é aberto pela competência de referência do dia (mês anterior ao vencimento); ao protocolar, a baixa é gravada no vencimento do mês seguinte. Itens prontos podem ser protocolados em um clique; itens âmbar exigem decisão humana (informar competência, parametrizar, conferir). Se já existe protocolo, escolha **Substituir**, **Complementar** ou **Manter atual**.

Competência nunca é adivinhada: o sistema usa o período declarado e exige escolha quando há duas candidatas. Arquivos suspeitos (criptografado, corrompido, grande demais) vão para quarentena e **nunca** são apagados pelo fluxo normal. A auditoria registra cada ação em nome do operador; nenhum CPF/CNPJ, caminho absoluto ou valor extraído aparece nos eventos.

**Consistência da baixa:** o app confere sozinho, em segundo plano e ao abrir o painel, se cada documento protocolado tem baixa no calendário, vínculo e registro de protocolo coerentes. Inconsistências seguras (baixa ausente, vínculo nulo, registro incompleto) são corrigidas automaticamente e auditadas. O que exige decisão humana (vínculo inativo, vencimento fora do período, competência sem ocorrência) aparece na seção **Consistência da baixa** com o motivo. O botão **Verificar e corrigir** roda a conferência na hora.

### Mandato e "Protocolar direto"

No painel **Documentos** de cada par cliente/obligação, a seção **Mandato para esta obrigação** mostra o estado do mandato. Informe o **ID do mandato**, a finalidade e a data de consentimento, e salve — sem mandato ativo o documento cai em **Atenção necessária** com `MANDATE_REQUIRED`. O interruptor **Protocolar direto** vale somente para aquele par e sobrescreve o padrão global de Configurações; desligue-o para exigir conferência. O mandato fica no banco (tabela `document_mandates`); a variável de ambiente só é aceita em desenvolvimento, nunca na build distribuída.

### Purga e retenção

Em **Configurações → Arquivos e retenção** ajuste **Retenção de documentos** (padrão 90 dias) e **Retenção de metadados** (padrão 1825 dias = 5 anos). **Prévia da purga** mostra apenas quantidades e motivos — nenhum nome de arquivo. **Executar purga** pede confirmação e registra `file.purged`. Documentos com protocolo registrado são preservados até completar 5 anos. O aplicativo também executa a purga diariamente e encerra o agendador ao fechar; nenhuma tarefa fica pendente no `before-quit`.

## 12. E-mail

O módulo **E-mail** concentra a comunicação do escritório. O menu fica em **Trabalho → E-mail**.

- **Caixa de entrada** (`/email`): mensagens por conta (ou todas), leitura em texto seguro e busca. A aba **Fila** mostra os envios pendentes, e **Novo e-mail** abre a composição.
- **Contas** (`/email/contas`): cadastro e teste de conexão das caixas, definição da conta padrão e remoção. O assistente pede provedor, conta, remetente e servidores; a senha fica no cofre.
- **Comunicados** (`/email/comunicados`): envio em massa por e-mail, com prévia de público, aprovação e acompanhamento por lotes.
- **Rotinas** (`/email/rotinas`): agendamento recorrente de comunicados e avisos de entrega. As rotinas rodam enquanto o aplicativo estiver aberto, inclusive minimizado na bandeja.
- **Configurações de e-mail** (`/email/configuracao`): liga/desliga o módulo, intervalo de sincronização, retenção, limite de anexo e credenciais OAuth de Google e Microsoft.

O recebimento usa IMAP e o envio usa SMTP; Google e Microsoft conectam por OAuth2. Anexos recebidos suspeitos vão para quarentena. O canal de comunicação implementado é o e-mail.

## 13. Central de notas fiscais

A **Central de notas fiscais** consulta o acervo fiscal do escritório, com abas por tipo de documento e filtro por empresa (quando o módulo correspondente está ligado). A tabela também oferece período padrão no mês atual, botões rápidos (Este mês, Hoje, Últimos 90 dias, Todo o período, Personalizado) e filtros avançados por número da nota, produto, CFOP, CST ICMS, CST PIS/COFINS, CST IBS e cClassTrib.

- **DF-e**: NF-e (55), NFC-e (65), CT-e (57), CT-e OS (67), MDF-e (58) e eventos coletados do webservice nacional, além de notas emitidas importadas do portal SEFAZ/DT-e. A tela permite sincronizar, recuperar notas por período ou chave e abrir os XMLs/PDFs.
- **NFS-e**: documentos coletados do ADN Contribuintes (XML e PDF), em modo somente leitura, de todas as empresas. A gestão (buscar no ADN, importar, remover do índice e regenerar PDF) fica em `/nfse/coletas`.

A coleta de NFS-e ainda está em homologação: não use em produção.

## 14. Backup e migração

### Backup de certificado

1. Abra **Certificados**.
2. Clique no ícone de backup do certificado com PFX no cofre.
3. Defina uma frase-senha com pelo menos 12 caracteres.
4. Salve o arquivo `.pvbackup` cifrado em local seguro.

O backup contém o PFX cifrado com Argon2id + AES-256-GCM. Ele não contém a chave-mestra do cofre. Guarde a frase-senha separadamente. A versão 0.1.x apenas exporta esse envelope; não há importação/restauração de `.pvbackup` na interface.

### Backup dos demais dados

Não há backup automático do banco. Para preservar cadastros, credenciais e auditoria:

1. Feche o aplicativo.
2. Copie `%APPDATA%\AurumBit Portal\aurumbit-portal.db` e, se existir, `aurumbit-portal.db-wal`.
3. Proteja a cópia com criptografia de disco e controle de acesso.

A cópia do banco não é suficiente para abrir o cofre em outra máquina: a chave `vault.key` está vinculada ao DPAPI do perfil. Para migrar, exporte os PFX individualmente e recadastre as credenciais, ou planeje a migração com o suporte.

### Restauração

- **Certificado:** a versão 0.1.x não restaura `.pvbackup` pela interface. Mantenha o PFX original para reimportar; o envelope cifrado só é útil com decifração técnica externa usando a frase-senha.
- **Dados:** restaure o banco com o aplicativo fechado e mantenha o mesmo perfil Windows/chave.
- **Teste:** após restaurar, execute o teste de injeção e abra uma sessão de teste.

## 15. Segurança no dia a dia

- Use um perfil Windows exclusivo e bloqueie a tela ao se afastar.
- Ative BitLocker.
- Não use certificados de produção em spike, VM ou máquina de terceiros.
- Confira o titular e o thumbprint antes de autenticar.
- Não compartilhe senhas por chat, e-mail ou planilha.
- Limpe a área de transferência após copiar segredos.
- Feche sessões que não estão em uso.
- Revogue certificados comprometidos na AC e troque as senhas.
- Exporte a auditoria periodicamente e proteja os arquivos.
- Antes de descartar a estação, remova certificados e a pasta `%APPDATA%\AurumBit Portal`.

## 16. Perguntas frequentes

**O AurumBit Portal guarda minhas senhas na nuvem?**
Não. Tudo fica na estação. Não há backend nem telemetria.

**Posso usar certificado A3?**
Não. A3, token, smart card e PIN não são suportados nesta versão.

**Por que o portal não aceita meu certificado?**
Verifique validade, chave privada, cadeia ICP-Brasil, vínculo com o cliente, instalação em `CurrentUser\My` e se o portal aceita A1. Rode o teste de injeção.

**Fechar a sessão apaga os cookies?**
Não. A partição é persistente. O aplicativo não limpa cookies/storage ao fechar a janela.

**O bloqueio por inatividade funciona?**
A opção é armazenada, mas o bloqueio automático não está implementado na versão 0.1.x. Use o bloqueio do Windows.

**A auditoria é apagada após o prazo configurado?**
Não automaticamente. A purga precisa ser feita manualmente.

**O que acontece se eu perder o `vault.key`?**
O cofre não abre. Restaure um backup ou recadastre os dados. Não há recuperação pela equipe do AurumBit Portal.

**Posso abrir dois clientes no mesmo portal ao mesmo tempo?**
Sim, em janelas e partições separadas, desde que cada um tenha certificado/credencial e limite disponível.

**O aplicativo funciona offline?**
Cadastro, consulta e auditoria sim. Os portais exigem rede.

**O link externo é seguro?**
Ele sai do isolamento e abre no navegador padrão. Confirme a URL e mantenha a opção de confirmação ativada.

Para problemas, consulte [SUPPORT.md](SUPPORT.md).


## 17. Assinaturas digitais (PAdES-B-T)

Assine PDFs com certificado ICP-Brasil A1 do cofre. O documento original nunca é sobrescrito: é gerado `<nome>-assinado.pdf` ao lado dele. A assinatura é PAdES-B-T (com carimbo de tempo RFC 3161) e pode ser verificada em https://validar.iti.gov.br e no Adobe Acrobat/Reader (com raízes ICP-Brasil instaladas).

O carimbo visual é premium: cabeçalho azul-marinho com título "ASSINADO DIGITALMENTE", selo do ITI, filete dourado e QR para o validador do ITI. Exibe nome, documento, emissor do certificado (AC) e data — sem localização. Os textos quebram/encolhem automaticamente para nunca estourarem o quadro; o bloco adota exatamente o tamanho desenhado (piso absoluto de 40 x 16 pt); abaixo do tamanho natural (140 x 104 pt) o conteúdo encolhe proporcionalmente para caber, como o Adobe Reader escala a aparência do carimbo. A prévia tem zoom (50%–400%) e a posição do carimbo acompanha o zoom na mesma proporção do documento.

Passos:
1. Abra Assinaturas no menu.
2. Escolha um certificado A1 com PFX no cofre (não vencido).
3. Clique em Escolher PDF e selecione um arquivo (até 50 MB). O original não será alterado.
4. Posicione o carimbo arrastando-o sobre a página e ajuste o tamanho (o tamanho do bloco desenhado é o tamanho do carimbo; o conteúdo encolhe proporcionalmente para caber). Use o zoom na barra inferior para ampliar e assinar onde desejar.
5. Revise e clique em Assinar PDF. Aguarde o carimbo de tempo.

A assinatura usa o PFX do cofre e não depende do repositório do Windows. Apenas o hash SHA-256 do valor da assinatura é enviado à TSA configurada (padrão DigiCert pública); o documento nunca sai da estação. A TSA pode ser trocada em Configurações (com botão Testar TSA).

Para problemas, consulte SUPPORT.md.
