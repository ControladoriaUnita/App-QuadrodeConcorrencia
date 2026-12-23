# Versões do QC Unità

- **dev**: branch local `dev`, onde as alterações são testadas e conferidas.
- **produção**: branch `main` no GitHub, publicada pela Vercel.

Cada versão é uma tag git (`v01`, `v02`…). Uma versão só vai para a produção depois de liberada. O `main` avança até a tag liberada e é enviado ao GitHub com as tags.

## Testes de regressão

O comando `npm run verificar`, rodado em `qc-unita`, checa tipos e cores, roda os testes de regras e de API (Vitest), roda os testes de tela (`npm run test:e2e`, Playwright no Edge) e faz o build.

Os testes de tela ficam em `qc-unita/e2e`. Eles abrem o app inteiro no modo demonstração, com banco em memória e ERP simulado, e nunca tocam no Supabase nem na UAU. Cobrem obras (inclusive arquivar), orçamento e filtros, quadro de concorrências, QC (abas, mapa, preço, "Sem Fornecedor" vencedor), aprovações por alçada, contrato e aditivo, e nova concorrência. Um teste também falha se a página der erro de JavaScript, erro no console ou 5xx na API.
- Toda versão precisa passar nele antes de ganhar a tag.
- Todo bug corrigido ganha um teste que reproduz o problema: o teste falha antes da correção e passa depois.

Três barreiras impedem que uma versão com teste quebrado chegue aos usuários:
1. A tag só é criada depois que o `verificar` passa.
2. O hook `.githooks/pre-push` bloqueia o envio ao `main` se o `verificar` falhar. Ele é ativado com `git config core.hooksPath .githooks`. Se o código do app (pasta `qc-unita`) já passou no `npm run verificar:commit`, rodado depois do commit, o hook não repete a verificação.
3. A Vercel roda `verificar:vercel` (tudo, menos os testes de tela, que precisam de navegador) como build. Se um teste falhar, a produção não é publicada.

| Ambiente | Versão |
|---|---|
| produção | v98 |
| dev | v98 |

## v98 — produção (2026-12-23)

- **Gerador de estruturas por torre e pavimentos.** Informa torres, pavimentos, halls e áreas comuns (térreo e cobertura opcionais), todos no último nível, direto abaixo da torre: TORRE-01, PVT-01, HALL-01, AC-01. Os apartamentos saíram do gerador. Sem migration.

## v97 — produção (2026-12-23)

- **Estruturas de contrato criadas pelo app** (módulo Contratos). A tela, que saiu na v75, voltou. Sem migration: usa a tabela `work_structures` (031).
  - Gerador de torres no padrão de códigos do UAU (BL001, TÉRREO, PVT-01, APT0101, COB-01): blocos, pavimentos, apartamentos por pavimento, térreo e cobertura. As linhas podem ser ajustadas à mão.
  - O envio ao UAU vai em partes e mostra o andamento. Se o UAU recusar uma linha, dá para corrigir as que faltam e continuar de onde parou. Depois de enviada, a estrutura não muda pelo app.
  - A ligação da estrutura com o contrato continua na tela do contrato no UAU, que não tem rota de API para isso; a medição lê o resultado.

## v96 — produção (2026-12-23)

- **Acordos corporativos: qualquer linha do orçamento paga um insumo do acordo**, na dinâmica dos insumos referência do QC. Sem migration; as verbas amarradas na v95 continuam valendo.
  - Em "Amarrar verba", cada insumo do acordo recebe linhas de qualquer insumo ou IP, em % ou R$. Um insumo pode ter várias linhas, e uma linha pode pagar vários insumos. O selo "Outro insumo" marca os diferentes.
  - "Vincular insumos iguais" liga de uma vez as linhas de mesmo código com saldo. A tela avisa quando a linha passa do saldo e quando o acordo está acima do orçado.
  - O GP leva o código, a unidade e o preço do insumo do acordo, com o IP e a verba da linha vinculada; quem aprova vê "Pago pela verba de…". O mesmo insumo no mesmo IP vai ao UAU como um item só.
  - Acordos vigentes sem insumo igual no orçamento aparecem ao marcar a caixa no topo da tela.

## v95 — produção (2026-12-23)

- **Tela Acordos corporativos** (módulo Contratos). Mostra, por obra, os acordos vigentes do UAU com algum insumo no orçamento dela, menos os que excluem a obra. Migration 045, a rodar antes de publicar.
  - Os acordos vêm da Consulta Geral nº 29 do UAU, "QC Unita - Acordos corporativos" (variável opcional `UAU_CONSULTA_ACORDOS_ID`). A rota da API só lê a Lista de Preço Referência, que está vazia na Unità.
  - **Amarrar verba:** a verba informada fica reservada na linha do orçamento, com o selo AC-…. Passar do saldo da linha é permitido e sinalizado.
  - **Gerar processo:** cria o GP com o fornecedor, os insumos e o preço do acordo. O valor abate da verba amarrada, sem contar duas vezes no orçamento, e só o que passar dela consome a linha de novo.
  - Todo GP de acordo passa pela alçada, mesmo dentro do preço e da verba. Quem aprova vê o que passou do acordo.
  - Acordo vencido não recebe verba nem gera GP, mas continua na tela com o saldo. Com o UAU fora do ar aparecem os já amarrados.

## v94 — produção (2026-12-22)

- **Linha do orçamento incluída em QC já aprovado consome a verba na hora.** Antes, o orçamento lia só a revisão aprovada: a linha puxada na revisão nova aparecia livre e sem o selo do QC até a aprovação, e outra concorrência podia puxá-la. Agora conta como "em cotação" ou "em aprovação", inclusive o aumento do % de uma linha já aprovada.
  - O aprovado conta uma vez só. Linha removida ou revisão reprovada libera a verba. O valor contratado da obra só muda com a aprovação da revisão nova. Sem migration.

## v93 — produção (2026-12-22)

- **Bateria de testes por perfil.** Os 8 cargos passam por todas as telas do seu menu e todas as abas do QC, e a API é testada em todas as rotas. Fica no `verificar`. O que ela achou e foi corrigido:
  - **Clique duplo gravava duas vezes.** Nos botões que gravam, o segundo clique de um clique duplo agora é ignorado.
  - **Busca nas listas:** quem tem o termo no nome vem antes de quem só o tem nas palavras-chave. Digitar "Cimento" e dar Enter escolhia outro insumo.
  - **"Devolver" na primeira etapa** de GP e medição sumiu: não há etapa anterior, e o app sempre recusava.
  - **Aba Histórico do QC** só aparece para quem tem a permissão de consultá-lo. Sem migration.

## v92 — produção (2026-12-22)

- **Consulta ao UAU repete quando ele falha.** O UAU às vezes responde HTTP 500 a consultas simultâneas e funciona logo depois. O app repete até duas vezes antes de mostrar o erro, só nas consultas: gravação nunca se repete.
- **Gerador de processos sem anexos.** A área de anexos saiu da tela do GP e o processo vai ao UAU sem arquivos. Os anexos antigos não foram apagados e seguem no backup do SharePoint. Sem migration.

## v91 — produção (2026-12-22)

- **Link de cotação: proposta completa é obrigatória.** Quem cota algum item só envia com o arquivo da proposta e as condições comerciais (prazo, pagamento, reajuste, nº e validade). Quem marca "Não possuo" em tudo pode enviar sem eles. Migration 044.
  - O arquivo pode ser de qualquer formato, até 20 MB, menos programas e scripts.
- **Assistente de Pagamentos agora é Gerador de processos (GP).** Os códigos passam de AP-001 para GP-001, com a mesma numeração. Na concorrência de material, a aba é "Ordens de compra" e o botão é "Gerar ordem de compra". Migration 043.
  - Continuam com o nome antigo: o que já foi ao UAU, as pastas de backup já criadas no SharePoint e o endereço da página.

## v90 — produção (2026-12-22)

- **AP mostra a situação real no UAU.** Cada AP enviado traz a ordem de compra (OC), o pedido, o entregue e o saldo por insumo, e os processos da OC com nota e situação do pagamento. A lista de APs ganhou as colunas "Situação no UAU" e "Saldo da OC". Só consulta, lida na hora: nada é gravado no app.
  - O saldo é da OC inteira: na entrega parcial o UAU divide a OC em mais processos.
- **Orçamento mostra o AP de um QC na linha**, ao lado do selo do QC, sem contar a verba duas vezes. O indicador "Verba comprometida" do Assistente de Pagamentos soma todos os APs. Sem migration.

## v89 — produção (2026-12-22)

- **AP de QC não leva mais a concorrência ao UAU.** O UAU recusava o processo por falta de permissão do serviço dele na pasta `#Arquivos`. A concorrência fica só no backup do SharePoint. Os anexos do próprio AP (nota, boleto) continuam indo, e dependem dessa permissão no UAU. Sem migration.

## v88 — produção (2026-12-22)

- **Assistente de pagamentos: vínculo de IP controlado por verba.** O UAU recusava o processo ("Para Vínculo PL do tipo 2 - Verba a quantidade informada deve ser 1"). O app agora lê o tipo de controle do IP no planejamento (`TipoControle`) e, na verba, manda o vínculo com quantidade 1 e o valor do item. O item mantém a quantidade real.
- **AP de QC leva a concorrência ao UAU.** Vão junto a planilha do quadro aprovado, o PDF do fluxo de aprovação e os anexos do QC (os gerais e os do fornecedor do AP, como nos contratos). Se o app não conseguir ler a concorrência, o AP não é enviado. Sem migration.

## v87 — produção (2026-12-22)

- **QC de material gera processo de pagamento (AP), não contrato.** Com o Tipo do pedido = Material, a aba "Solicitação de contrato" vira "Pagamentos (AP)" e o tipo de contrato deixa de ser exigido no envio.
  - O QC aprovado vira um saldo por fornecedor e insumo. Cada AP abate dele, rascunho inclusive; cancelado ou reprovado devolve.
  - Dentro do saldo e do preço aprovados vale a aprovação do QC, e o AP já pode ir ao UAU. Acima, segue a alçada do Assistente de Pagamentos.
  - O AP de um QC não consome a verba do orçamento de novo; só conta o que passar da verba do QC.
  - QC de material que já tem contrato continua no contrato. Mudar o tipo para Material cancela o contrato em rascunho; com AP ativo, o tipo não muda.
  - **Rodar a migration `042_payment_from_qc.sql` no Supabase antes de publicar**: sem ela o Assistente de Pagamentos para.
- **Assistente de pagamentos: "Controla estoque" e "Acompanha entrega" não podem ser marcados juntos.** Marcar um bloqueia o outro.
- **Assistente de pagamentos: IP atualizado no envio.** Ao enviar para aprovação, cada item passa a usar o IP atual da linha do orçamento.

## v86 — produção (2026-12-22)

- **Administrador exclui medições e APs em qualquer situação**, inclusive já enviados ao UAU. O registro sai do app com os anexos, a verba do AP volta a ficar livre e o histórico guarda quem excluiu. Nada muda no UAU, e a tela avisa antes de confirmar. Os demais usuários seguem com as regras de antes.
- O botão "Apagar (dev)" das medições saiu: não funcionava com as medições lidas do UAU, e o novo Excluir ocupa o lugar dele. Sem migration.

## v85 — produção (2026-12-22)

- **Aditivos e distratos em Minhas aprovações.** O pedido aparece para quem decide a etapa atual e abre o contrato na aba de aditivos.
- **Correção no backup do SharePoint: aprovações dos aditivos e distratos.** As etapas (quem decidiu, quando, comentário) saíam vazias no JSON e no Excel, tanto na pasta do aditivo (v83) quanto na do QC (desde a v70). Os QCs e aditivos com etapas sobem de novo sozinhos, na rotina diária ou em "Enviar tudo agora". Sem migration.

## v84 — produção (2026-12-22)

- **Versão do app na tela de entrar.** Aparece no rodapé, ao lado de "Unità Engenharia · uso interno". O número fica em `src/lib/version.ts`; um teste falha se ele não for o da versão mais nova deste arquivo.

## v83 — produção (2026-12-22)

- **Backup no SharePoint de todos os módulos.** Medições, Assistente de Pagamentos, aditivos, distratos e custos fora de escopo passam a ser gravados como os QCs (JSON, Excel, histórico, anexos), cada módulo na sua pasta dentro da obra. O histórico passa a trazer também a inclusão e a exclusão de anexos; por isso cada QC com anexos sobe uma vez de novo.
  - **Rodar a migration `041_backup_modules.sql` no Supabase antes de publicar**: sem ela o backup para.
- **Minhas aprovações: pagamentos e medições sempre visíveis.** As duas filas aparecem mesmo vazias, logo abaixo das concorrências. Antes só surgiam, no fim da tela, quando havia pendência.

## v82 — produção (2026-12-22)

- **Medição por estrutura do contrato.** O app lê a estrutura copiada para cada contrato no UAU (tabela `EstruturaContrato`) pela Consulta Geral nº 28, "QC Unita - Estruturas dos contratos de servico (medicoes)", cadastrada pelo app na pasta Personalizado (parâmetro Empresa). Contratos com estrutura abrem a grade e o mapa por pavimento ou apartamento.
  - Cada acompanhamento vai ao UAU com a sequência e o código do item da estrutura (`cod_estrutura`).
  - Se a consulta falhar, a medição fica no total com um aviso; linha lançada num pavimento que a estrutura não tem mais barra o envio antes de gravar.
  - `UAU_CONSULTA_ESTRUTURA_ID` passa a ser opcional (padrão 28).

## v81 — produção (2026-12-22)

- **Assistente de pagamentos: mês do planejamento do vínculo.** O vínculo ia sempre no mês corrente e o UAU recusava ("Não existe planejamento disponível") quando o IP está planejado em outro mês. Agora usa o mês planejado do IP lido no saldo do UAU: o primeiro com saldo que cubra o item.
- **Mensagens de erro do UAU inteiras.** Antes eram cortadas em 200 caracteres e mostravam caracteres de controle.

## v80 — produção (2026-12-22)

- **Assistente de pagamentos: previsão de entrega obrigatória.** O UAU recusava o processo sem `DataPrevisaoEntrega`, mesmo sem acompanhar entrega (o Swagger diz que não é obrigatória). A data agora é pedida em todo processo e vai sempre ao UAU.
  - Processo já aprovado sem a data: aparece um campo de data ao lado de "Enviar ao UAU"; a data informada fica gravada no processo.

## v79 — produção (2026-12-21)

- **Assistente de pagamentos: envio ao UAU liberado em todas as obras.** Saiu a trava que deixava enviar só na obra CTEST (e a variável `PAYMENT_UAU_OBRAS`), junto com o aviso "Envio ao UAU em teste".

## v78 — produção (2026-12-21)

- **UAU: recusa intermitente do token de integração.** Quando o UAU responde HTTP 400 "O token de integração não foi autorizado para acessar este cliente" (a chamada não é executada), o app faz login de novo e repete uma vez, em vez de mostrar o erro (ex.: no "Enviar ao UAU" da medição).

## v77 — produção (2026-12-21)

- **Medição: escolher o mês PL no envio ao UAU.** Ao clicar em "Enviar ao UAU", o mês do planejamento (`mes_pl` dos acompanhamentos) pode ser trocado. Ele vem preenchido com o mês do fim do período, que era o valor fixo até aqui.

## v76 — produção (2026-12-21)

- **Indicadores do topo das telas:** texto longo (ex.: nome do fornecedor na Medição) corta com reticências e aparece inteiro ao passar o mouse, em vez de invadir o indicador ao lado.

## v75 — produção (2026-12-21)

- **Medições de contratos do UAU** (menu Medições → Medições de contratos). O app lista os contratos de serviço da obra direto do UAU, com itens, preços e o que já foi medido lá.
  - O engenheiro lança a medição em quantidade ou em % do contratado, por item e por pavimento, vendo o saldo. O app não deixa passar do contratado (UAU + medições do app ainda fora dele).
  - A estrutura (torres e pavimentos) vem do UAU, onde é ligada ao contrato, por uma Consulta Geral (variável `UAU_CONSULTA_ESTRUTURA_ID`). Sem ela, mede no total.
  - Anexos (fotos, planilha de medição) vão ao UAU, no contrato, junto com a medição.
- **Aprovação.** Alçada nova "Medição de contrato" em Fluxos de aprovação (padrão: Gerente / Coordenador de Obra); a medição aparece em "Minhas aprovações". Aprovada, "Enviar ao UAU" grava os acompanhamentos e a medição em aberto; aprovação final e pagamento seguem no UAU.
- **Saiu** a criação de estrutura pelo app (tela Estruturas).
- **Banco.** Migração `040_measurements_uau.sql` (já rodada): medição por obra + nº do contrato no UAU, permissão `measurement.manage` (administrador, Suprimentos e Engenharia), anexo da medição.

## v74 — produção (2026-12-21)

- **Assistente de pagamentos: escolher os insumos no orçamento completo.** O botão "Escolher no orçamento" abre a árvore da obra (Item → composição → insumo), com busca e filtros.
  - O "% a consumir" digitado vira o valor do item (custo total da linha × %) e a quantidade proporcional. Os dois podem ser ajustados depois no processo.
  - Linhas sem saldo também podem ser escolhidas, até 100%. O estouro aparece em vermelho, mas não bloqueia.
  - Na nova concorrência a escolha continua limitada ao saldo livre.

## v73 — produção (2026-12-21)

- **Módulo novo: Assistente de pagamentos** (menu Contratos → Assistente de pagamentos). A obra lança um processo de pagamento com:
  - o tipo do processo, o fornecedor (o mesmo cadastro dos contratos), estoque e entrega;
  - um valor para cada linha do orçamento;
  - parcelas com nota fiscal e código de barras;
  - anexos (NF, boleto).
- **Consumo da verba.** O valor de cada item consome a verba da linha e aparece no orçamento com o selo azul `AP-…`. Se a verba estourar, o app avisa, mas não impede o lançamento. Processos cancelados ou reprovados deixam de consumir.
- **Aprovação.** Vai pela alçada nova "Assistente de pagamento", que se ajusta em Fluxos de aprovação (padrão: Gerente / Coordenador de Obra). O processo aparece em "Minhas aprovações".
- **Envio ao UAU.** Depois de aprovado, o botão "Enviar ao UAU" grava o processo pelo `ProcessoPagamento/GerarProcesso`. O CAP vem do cadastro do insumo e o vínculo vem do planejamento do IP. Por enquanto o envio está liberado só para a obra CTEST; outras obras entram pela variável `PAYMENT_UAU_OBRAS` (lista de obras ou `*`).
- **Banco.** A migração `039_payment_assistant.sql` só cria tabela e permissões novas: `payment.read` e `payment.manage`.

## v72 — produção (2026-12-21)

- **Backup no SharePoint com a permissão `Sites.ReadWrite.All`**, que se configura só no Entra, no lugar de `Sites.Selected`. A mensagem de erro de permissão e `qc-unita/docs/BACKUP_SHAREPOINT.md` foram atualizadas. O código do backup não mudou.

## v71 — produção (2026-12-21)

- **Correção urgente: a v70 derrubava a API na produção.** A biblioteca do Excel do backup depende de um pacote só-ESM, e o Node da Vercel não carrega esse pacote com `require()`. Importada no topo do arquivo, ela fazia a função falhar ao iniciar, e todas as telas mostravam "A server error has occurred". Agora ela só é carregada na hora de gerar o Excel.
- Teste novo (`server/runtime-imports.test.ts`): todo pacote importado no topo do servidor precisa carregar com `require()` sem suporte a ESM.

## v70 — produção (2026-12-21)

- **Backup das concorrências no SharePoint**, independente do banco do app. Cada QC ganha uma pasta (obra › QC) com o JSON completo, o Excel para leitura, o histórico de alterações, os anexos e o PDF do fluxo de aprovação de cada contrato. Nada é apagado lá: anexo removido vai para `Removidos`, e QC apagado recebe `APAGADO NO APP.txt`.
- Os gatilhos do banco colocam o QC na fila a cada alteração, e a API envia em seguida. Uma rotina diária confere tudo e reenvia o que falhou.
- Tela nova **Backup SharePoint** (só o administrador), em Cadastros e configurações: link da pasta, teste de gravação, situação, erros e "Enviar tudo agora".
- Migration 038. Antes de liberar: `Sites.Selected` com escrita no site intra-controladoria e `CRON_SECRET` na Vercel. Veja `qc-unita/docs/BACKUP_SHAREPOINT.md`.

## v69 — produção (2026-12-18)

- **Link "Solicitar cadastro" pela variável `SUPPLIER_SIGNUP_URL`.** O endereço do app de Cadastro de Fornecedores passa a ser lido pelo servidor (vale também o nome antigo `VITE_SUPPLIER_SIGNUP_URL`).

## v68 — produção (2026-12-18)

- **Login com o app dentro do portal (iframe), no Chrome e no Safari.** A Microsoft não abre dentro de iframe: aberto assim, o botão Entrar abre o login numa janela à parte, no próprio clique, e a sessão volta ao app do portal. Fora do iframe, o login segue igual.

## v67 — produção (2026-12-18)

- **Ordem das abas do QC:** Anexos passa a vir antes de Solicitação de contrato.

## v66 — produção (2026-12-18)

- **Sem etapas gerais.** O QC só vai para aprovação por um fluxo de Contratação; sem fluxo ativo, o envio é recusado com aviso.
- **Fluxo escolhido no envio do QC.** A janela de envio lista todos os fluxos de Contratação ativos, com o que combina com o pedido marcado como sugerido.
- **Aprovação do Planejamento à parte do fluxo.** Depois do envio do QC, só o Planejamento altera os vínculos de planejamento da solicitação de contrato e pode aprová-los a qualquer momento, sem travar o fluxo. Sem essa aprovação o contrato não vai ao UAU; se vínculo ou item mudar, ela cai. Precisa da **migration 037**.
- **Cargo Orçamentos** (consulta e aprova etapas) e **criação de cargos** pelo administrador em Usuários e permissões (nome e permissões). Cargo Orçamentos vem na **migration 037**.

## v65 — produção (2026-12-17)

- **Estruturas e Medições fora da versão 1.** Os módulos saem do menu e as rotas ficam desligadas; o código continua no app. Para liberar, `MODULO_MEDICOES = true` em `src/lib/modules.ts`.
- **Aprovação pelos cargos.** O fluxo de aprovação só salva etapas com cargo que tenha a permissão "Aprovar ou reprovar etapas"; assim todo usuário com o cargo da etapa decide e recebe o e-mail. Fluxos já salvos não são reconferidos: revise-os na tela Aprovações.
- **Manual de uso** atualizado: sem Estruturas e Medições, com a regra dos cargos e os avisos por e-mail.

## v64 — produção (2026-12-17)

- **Devolver ao aprovador anterior.** Além de aprovar e reprovar, quem decide a etapa do QC, aditivo ou distrato pode devolver à etapa anterior, com motivo obrigatório. A etapa anterior volta a ficar pendente com o motivo à vista, as aprovações antes dela continuam valendo e o aprovador é avisado por e-mail. Na primeira etapa não há devolução. O mapa continua bloqueado para edição.
- **Correções do dev em qualquer situação.** O dev (`DEV_EMAILS`) reabre ou apaga concorrência, contrato e aditivo, e apaga medição já enviada ao UAU, sempre com motivo, que fica na auditoria. Apagar devolve a verba usada e não tem volta. Nada muda no UAU; contrato reaberto mantém o número e não é enviado de novo. Precisa da **migration 036**.

## v63 — produção (2026-12-17)

- **Consulta de fornecedores, IPs e insumos para todos.** Qualquer pessoa com cargo consulta, mesmo com cargo só numa obra (antes só cargo global). Precisa da **migration 035** (regra de leitura de fornecedores no banco); cadastrar e editar não mudam.
- **Pedido com origem Obra não passa pelo engenheiro.** As etapas do papel Engenharia saem do plano de aprovação do QC; as demais e as alçadas seguem iguais. QCs já enviados mantêm as etapas do envio.
- **Mapa de cotação só com IM e IS.** O insumo livre e o insumo da obra não trazem mais IP, e o servidor recusa IP como insumo criado no mapa (o UAU não aceita no contrato). O vínculo de planejamento (IP) continua. O insumo livre dos custos fora de escopo segue a mesma busca. O preenchimento automático pelas referências não mudou.

## v62 — produção (2026-12-17)

- **Avisos por e-mail.** Quem decide a etapa recebe o pedido de aprovação do QC, do aditivo ou do distrato. Quem acompanha o QC (responsáveis e quem criou ou enviou) recebe cada decisão com o comentário, nova revisão do mapa, cotação recebida de fornecedor, e contrato concluído, enviado ao UAU ou cancelado. Quem fez a mudança não recebe o próprio aviso, e o simulado não dispara e-mail. Usa a mesma caixa do link de cotação (`MAIL_SENDER`); falha no envio só vai para o log.
- **Excluir usuários e obras, só o dev.** Exclui quem é administrador e está na variável nova `DEV_EMAILS`; sem ela, em produção ninguém exclui. A exclusão de obra, antes de qualquer administrador, passa a seguir a mesma regra. O usuário excluído perde o acesso e sai da lista; o histórico guarda o nome. Quem está ligado a um diretor precisa ser trocado antes em Fluxos de aprovação.
- Documentação do login com a Microsoft corrigida (endereço do locatário sem `/v2.0`, cadastro aberto com tela de espera). Sem migration.

## v61 — produção (2026-12-16)

- **Revisão do mapa antes da aprovação.** Com o QC em rascunho já dá para criar novas revisões, uma por rodada de negociação. A nova copia tudo, inclusive a vencedora indicada; a anterior passa a "Substituída", só para consulta, e não conta no orçamento. Com o QC em aprovação, continua bloqueado criar revisão.

## v60 — produção (2026-12-16)

- **Tela de espera para quem ainda não tem cargo.** Depois do primeiro login, a pessoa sem cargo vê "Aguardando liberação" em vez do app vazio. Quando o administrador define cargo e obras em Usuários e permissões, o app abre sozinho.

## v59 — produção (2026-12-16)

- **Seleção em massa no orçamento.** O botão "Selecionar" abre caixas nas linhas; a de um Item ou composição marca os insumos abaixo que estão em tela. "Vincular ao IP" grava o mesmo IP em todos (ou volta todos ao IP do orçamento). As caixas também valem ao escolher insumos para uma concorrência.
- **A revisão é só do mapa.** Trocar de revisão, criar uma nova e enviar a revisão (rev01 em diante) para aprovação ficam na aba Mapa de cotação. O primeiro envio do QC continua na Solicitação de contrato.

## v58 — produção (2026-12-16)

- **Fornecedores do contrato no PDF do fluxo de aprovação.** Com múltiplos fornecedores, o PDF anexado ao contrato no UAU lista o principal e os demais, com código no UAU, nome e CNPJ, para alguém vinculá-los ao contrato pela tela do UAU. Com um só fornecedor, o PDF não muda. Contrato já enviado mantém o PDF antigo.

## v57 — produção (2026-12-16)

- **Corrigido: a retenção do contrato segue sempre o mapa do QC.** O % Ret. preenchido ou alterado no mapa depois de gerada a solicitação não chegava a ela, e o UAU recebia o valor antigo. Agora chega, e o envio ao UAU usa o % do mapa também nas solicitações já concluídas. Na solicitação, o % Retenção passa a ser só leitura.
- **Múltiplos fornecedores: aviso para completar no UAU.** A API do UAU só recebe o contratado principal e o indicador de múltiplos contratados. Depois do envio, a solicitação mostra o código e o nome dos demais, para incluí-los pela tela do UAU.

## v56 — produção (2026-12-16)

Migrations rodadas no Supabase antes de publicar: `033_contract_suppliers.sql` e `034_access_admin.sql`, nessa ordem.

- **Contrato com múltiplos fornecedores.**
  - Na criação do QC (e nos dados dele, em rascunho), informa-se se o contrato terá mais de um fornecedor e quais são.
  - No UAU, a vencedora vai como contratado principal e o contrato é marcado com múltiplos contratados. O 2º contratado da solicitação também conta.
  - Cada medição pode sair em nome de um dos fornecedores do contrato.
- **Adiantamento = linha de material.** Com % de material, o limite de adiantamento do contrato no UAU é o valor da linha IM07922.
- **Retenção técnica no contrato do UAU.** O % Ret. de cada serviço vai como desconto do item (código 012; `UAU_RETENTION_DISCOUNT_CODE` troca), sobre o valor sem a parte de material.
- Testado na CTEST: contrato nº 31 com múltiplos contratados, retenção de 5% (conferida pelo usuário no UAU) e limite de adiantamento de R$ 70. A medição em nome do segundo fornecedor ainda não foi testada no UAU.
- **Tela Usuários e permissões** (só para o administrador, em Cadastros e configurações).
  - Liga cada pessoa a um ou mais cargos, em todas as obras ou só em uma; corrige o nome e inativa o usuário.
  - Define o que cada cargo pode fazer. As permissões do Administrador não mudam, e ninguém tira o próprio acesso de administrador.
  - A pessoa aparece na tela depois do primeiro login com a Microsoft.
- **Corrigido no banco:** usuário inativo não conta mais como administrador nem como aprovador, e não consegue se reativar.

## v55 — produção (2026-12-16)

- **Anexos da concorrência também vão para o contrato no UAU.** O "Enviar ao UAU" passa a levar também os arquivos da aba Anexos da concorrência, junto com os da solicitação e o PDF do fluxo de aprovação.
  - Vão os do contratado (de qualquer revisão) e os gerais (memoriais e outros). Proposta ou documento de outro fornecedor, ou sem fornecedor informado, não vai.
  - Contrato que já está no UAU: se a concorrência tem anexos que ainda não foram, o botão "Enviar ao UAU" volta a aparecer e manda só o que falta.
  - Arquivos com o mesmo nome ganham número ("Proposta (2).pdf"), para um não se perder no UAU.

## v54 — produção (2026-12-16)

v52, v53 e v54 foram liberadas juntas, depois da v51 (convite a fornecedor fora do UAU), feita em paralelo.


- **Medição pelo mapa da estrutura.** Com estrutura, a nova medição abre no "Mapa da torre":
  - Cada torre é um prédio com os pavimentos empilhados, o mais alto em cima.
  - Estrutura de 2 níveis (torre › pavimento): mede por pavimento. Estrutura de 3 níveis (torre › pavimento › apartamento): cada pavimento mostra os apartamentos lado a lado e a medição é por apartamento.
  - Escolhe-se o serviço no alto; clicando no pavimento ou apartamento, digita-se a quantidade (ou o %).
  - A cor mostra o já medido mais o lançado agora: nada, parcial ou 100%, contra a parte de cada unidade (contratado ÷ nº de unidades).
  - A visão "Tabela" (a grade da v50) continua disponível, e o saldo, o total e os botões de salvar e enviar não mudaram.
- **Vincular estrutura a contratos pela tela de Estruturas.** Cada estrutura gravada no UAU mostra os contratos vinculados e ganha o botão "Vincular a contratos", com os contratos da obra no UAU. A regra continua: o vínculo de um contrato só muda enquanto ele não tiver medição.

## v53 (2026-12-16)

- **Linha de material dos contratos globais com o insumo IM07922 ("Materiais para contratos globais", VB no UAU).**
  - No mapa do QC, quando algum insumo tem % de material, o rodapé ganha a linha "Material · IM07922". Ela mostra, em cada fornecedor, na melhor condição e na escolha, a soma de total da linha × % material.
  - Na solicitação, a linha de materiais globais passa a mostrar o insumo IM07922 e explica como vai ao UAU.
  - No "Enviar ao UAU", a parte de material de cada item (total × %) sai do item (preço unitário e vínculos menores) e vai numa linha IM07922 com quantidade 1. Os vínculos dessa linha são o que saiu de cada IP: o total do contrato e o total vinculado a cada IP não mudam, e a parte de item sem IP continua sem vínculo.
  - Sem % de material, o contrato vai ao UAU exatamente como antes.
  - Testado na CTEST: contrato nº 30 com IS01434 R$ 60 + IM07922 R$ 40, os dois vinculados ao IP00102 (conferido pelo usuário no UAU).

## v52 (2026-12-16)

- **Orçamento: colunas com largura ajustável, como no Excel.** Arraste a borda direita do cabeçalho para alargar ou estreitar a coluna. A largura fica salva no navegador de cada usuário; duplo clique na borda volta ao padrão. Vale também para o orçamento da nova concorrência, com larguras salvas à parte.

## v51 (2026-12-16)

- **Fornecedor fora do UAU no QC:** na aba Fornecedores e condições, além de buscar no cadastro do UAU, dá para convidar só com **CNPJ e e-mail**. O fornecedor entra pelo CNPJ (validado pelos dígitos), com a etiqueta **Fora do UAU**, e o link de cotação já sai para o e-mail informado. CNPJ já cadastrado é reaproveitado. Quem edita o QC pode convidar, mesmo sem permissão de cadastrar fornecedores.
- **Solicitar cadastro:** o cartão do fornecedor fora do UAU tem o botão que abre o app de Cadastro de Fornecedores, para a obra pedir o cadastro. O endereço vem da variável `VITE_SUPPLIER_SIGNUP_URL` na Vercel (vazia, o botão não aparece).
- O contrato desse fornecedor só vai ao UAU depois do cadastro (regra que já existia); quando ele entra no UAU, a sincronização reconhece o CNPJ e a etiqueta some.

## v50 (2026-12-15)

Medições refeitas: a tela ficou mais simples e a medição passou a ser gravada no UAU (teste real na CTEST, contrato 28: medição nº 1 com dois pavimentos).
- **Corrigido: a medição era recusada pelo UAU.** O campo `Item` da medição levava a ordem da linha (1, 2…). Agora leva o número do item no contrato, que se repete quando o mesmo serviço é medido em vários pavimentos.
- **O período não pode começar antes do início do contrato.** O UAU recusa o acompanhamento nesse caso. Agora o app avisa antes de salvar e o servidor também bloqueia.
- **Não mede além do contratado.** Somando as medições anteriores e a atual, nenhum serviço pode passar da quantidade contratada (no app e no servidor).
- **Tela nova:**
  - No alto aparecem o fornecedor, o valor contratado dos serviços, o valor medido, o saldo a medir e as medições ainda fora do UAU.
  - O cartão "Como medir" mostra se o contrato mede no total ou por pavimento. A escolha só pode ser feita antes da primeira medição.
  - As medições aparecem numa tabela com período, o que foi medido, o valor e a situação. Rascunho pode ser editado.
  - A medição nova é lançada numa grade de pavimentos (agrupados por torre) por serviços, ou numa lista de serviços quando o contrato mede no total.
  - Pode lançar em quantidade ou em % do contratado. A grade mostra ao vivo o total do período, o valor e o saldo depois da medição.
  - O período sugerido começa no dia seguinte à última medição.
  - Dá para "Salvar rascunho" ou "Salvar e enviar ao UAU" de uma vez.

## v49 (2026-12-15)

- **Adiantamento no campo do contrato:** o valor de adiantamento da solicitação agora vai no próprio contrato criado no UAU ("permite adiantamento parcial" marcado e o limite de adiantamento em R$), como é feito à mão no UAU. O app deixa de criar o pedido de compra de adiantamento, e acaba a recusa por "contrato não aprovado". Testado na CTEST: no contrato nº 29, o UAU gravou o limite de R$ 40, conferido na tela do UAU.
- A seção 1.8 da solicitação fica só com o valor; a data e o CAP do adiantamento saem, porque só serviam ao pedido de compra. A solicitação enviada mostra o selo "Adiantamento no contrato: até R$ …", e a janela do "Enviar ao UAU" diz que o adiantamento vai no contrato.
- Pelo UAU, o limite de adiantamento só é aceito em contrato do tipo "Direto". Se o tipo de contrato não permitir, o UAU recusa a criação do contrato e o app mostra o motivo.
- Contratos enviados antes desta versão com pedido de adiantamento continuam com o selo do pedido.
- **Seção de adiantamento oculta por enquanto:** a seção 1.8 não aparece na solicitação. O envio do valor no campo do contrato está pronto e volta a valer quando a seção for reexibida.

## v48 (2026-12-15)

- **Estrutura amarrada ao contrato:** em Medições, cada contrato ganha o campo "Estrutura do contrato", para escolher uma estrutura (torres e pavimentos) da mesma obra já gravada no UAU. A estrutura fica fixa depois da primeira medição do contrato.
- **Medição por pavimento:** com a estrutura amarrada, cada serviço é medido por pavimento ("Torre A · 1º pavimento"), e o mesmo serviço pode entrar em vários pavimentos no mesmo período (botão "+ Pavimento"). Cada linha vai ao UAU como um acompanhamento do contrato, com o código da estrutura e a sequência do pavimento. Sem estrutura, a medição continua como antes.
- **Correção na medição:** o UAU lê as datas do acompanhamento como dia/mês/ano, e o app mandava mês/dia: toda medição era recusada com "erro ao processar sua requisição". Agora vai no formato certo, e o erro interno do UAU mostra a causa real. Contrato ainda não aprovado no UAU explica que é preciso aprová-lo lá antes de medir.
- Testado na CTEST: a estrutura de teste (código 41, Torre A com dois pavimentos) foi gravada no UAU, e a medição por pavimento chegou ao UAU com a data e a estrutura aceitas. Ela parou porque o contrato nº 28 não está aprovado lá.
- **Banco:** rodar a migration `032_contract_structure.sql` na produção antes de publicar (coluna `structure_id` na solicitação de contrato).

## v47 (2026-12-15)

- **Fluxo de aprovação em PDF:** o anexo do contrato no UAU passa de imagem SVG para `Fluxo de aprovação - <QC>.pdf`, uma página A4 com o visual do app: logo, dados do contrato (QC, obra, solicitação, nº no UAU, fornecedor, valor, revisão, tipo) e a linha do tempo das etapas com selo de situação, papel, quem decidiu e quando, e o comentário em destaque. Quebra em páginas quando há muitas etapas. Gerado no servidor com `pdf-lib`.
- A janela de confirmação do "Enviar ao UAU" deixa de falar em dois pedidos de adiantamento e explica o que vai: contrato, anexos com o PDF do fluxo e o adiantamento (gravado quando o contrato estiver aprovado no UAU). Com o contrato já no UAU, diz que vai só o que falta.

## v46 (2026-12-15)

- **Anexos da solicitação vão para o contrato no UAU:** o "Enviar ao UAU" anexa os arquivos da solicitação ao contrato (chave "Contrato <nº>", a mesma dos contratos lançados à mão), na pasta da obra: `<empresa>-<obra>\2-CONSTRUCAO\2-SUPRIMENTOS\8-CONTRATOS\<nº> - <título do QC>`. O UAU cria as subpastas. Empresa sem pasta própria (ex.: a de testes) usa `1-UNITA\UNITA\3-Suprimentos\QC Unita\<empresa>-<obra>`. Arquivo com o mesmo nome que já está no contrato não vai de novo, então um envio interrompido continua de onde parou. Contrato já no UAU com anexo ainda não enviado volta a mostrar "Enviar ao UAU", que grava só o que falta. A solicitação mostra o selo "Anexos no UAU".
- **Imagem do fluxo de aprovação em todo contrato:** junto com os anexos vai `Fluxo de aprovação - <QC>.svg`, com o QC, a obra, o contrato e o fornecedor, e cada etapa em ordem: papel ou diretor, situação, quem decidiu, quando (horário de Brasília) e o comentário. Contrato já enviado ao UAU sem a imagem volta a mostrar "Enviar ao UAU" para anexá-la.
- Testado na CTEST (contrato nº 28, pasta de Suprimentos). A gravação numa pasta de obra (ex.: `77-Vila 197`) ainda não foi testada.

## v45 (2026-12-15)

- **Adiantamento com insumos de serviço (IS):** o adiantamento agora é um só pedido de compra de adiantamento de contrato (tipo 1), com todos os itens (IS e IM) como insumo, igual ao contrato. Antes os IS iam num pedido de serviço (tipo 15), que pede uma composição do cadastro de serviços e recusaria o IS. Um pedido de serviço já gravado por envio antigo conta como feito, e o app não grava outro. O selo da solicitação mostra só o número do pedido.
- **Adiantamento antes da aprovação do contrato no UAU:** o contrato criado pelo app nasce pendente de aprovação no UAU, e o UAU só grava o adiantamento depois que ele for aprovado ("O contrato de material/serviço informado não está aprovado"). A mensagem agora explica isso e pede para aprovar o contrato no UAU e clicar em "Enviar ao UAU" de novo; o app já guarda o número do contrato e grava só o adiantamento que faltou.

## v44 (2026-12-15)

- **"Enviar ao UAU" com insumos de serviço (IS):** o app mandava cada IS como item de serviço (`TipoItem 0`), mas no UAU "serviço" é uma composição do cadastro de serviços. Por isso ele recusava com "O serviço com código ISxxxxx não existe ou encontra-se inativo", mesmo com o insumo ativo e confirmado. Agora IS e IM vão como item de insumo (`TipoItem 1`), como nos contratos lançados à mão no UAU, e o contrato com IS vai como misto (`Controle 2`); só com IM continua material. Causa confirmada no UAU com o contrato nº 2 da P077C (INFRATECH), lançado à mão, em que os IS estão como insumo, e testada na CTEST: o contrato nº 28 foi criado com o IS01434, e o vínculo de R$ 100 baixou o saldo do IP00102. A mensagem de recusa de item deixa de falar em tipo enviado.

## v43 (2026-12-15)

- **Recusa de item no "Enviar ao UAU" explicada por completo:** quando o UAU responde "O serviço com código ISxxxxx não existe ou encontra-se inativo", o aviso mantém a mensagem do UAU no título e embaixo lista os itens recusados (código, descrição e se foram enviados como serviço ou material). Ele também explica que o UAU confere o cadastro geral de insumos pelo tipo do item, e não o orçamento da obra. Diz ainda o que conferir no cadastro do UAU (ativo, confirmado e tipo igual ao enviado) e que nada foi criado no UAU, então dá para enviar de novo depois de corrigir.

## v42 (2026-12-14)

- **Escala pela tela (zoom já ajustado):** o app abre menor em notebooks, como um zoom do navegador: 87,5% em telas de até 1440 px de largura e 94% até 1700 px; monitores maiores ficam no tamanho normal. O menu lateral mantém largura mínima para os rótulos não quebrarem, e o topo, o menu e as abas fixas acompanham a escala.
- **Barras de rolagem finas e discretas** em todo o app (claras no menu lateral grafite).
- **QC sem rolagem lateral da página:** em telas de 1280 px ou menores, as tabelas de Vínculos e insumos e de Fornecedores empurravam a página para o lado; agora rolam dentro do próprio quadro.
- **Cabeçalho da obra em telas menores:** os cinco indicadores (orçamento, contratado, em aprovação, em cotação, saldo) ficam em uma linha só a partir de telas largas; em telas de até ~1280 px quebram em duas linhas com divisórias certas, sem passar da tela.
- Conferido em 768, 1024, 1280, 1366 e 1920 px, com o menu lateral aberto e recolhido, em todas as telas do app; teste de tela novo garante que obra, orçamento e QC não rolam na horizontal em 1024 px.

## v41 (2026-12-14)

- **Orçamentos do SharePoint sem baixar o arquivo à toa:** a cada 5 minutos o app só confere a versão do BD_Orçamentos.xlsx e baixa de novo apenas se ele mudou; antes baixava e lia o arquivo inteiro a cada 5 minutos. Cada carga registra nos logs da Vercel o tamanho do arquivo e o tempo de download e de leitura (`[sharepoint]`), para acompanhar o crescimento.

## v40 (2026-12-14)

- **Orçamentos do SharePoint mesmo quando o Excel na web recusa o arquivo:** se a Microsoft responder "Could not obtain a WAC access token" (o Excel na web não abre o arquivo, por tamanho ou proteção), o app baixa o BD_Orçamentos.xlsx e lê a aba Orçamento dele. O arquivo baixado vale por 5 minutos, como o cache dos orçamentos.

## v39 (2026-12-14)

- **Liberação mais rápida:** `npm run verificar:commit` verifica o código commitado e o marca como aprovado; o hook de envio ao `main` pula a verificação quando o código do app é o mesmo (por exemplo, quando só o CHANGELOG mudou). Os testes de tela deixam de falhar por queda de conexão do servidor de testes (`ERR_CONNECTION_RESET`/`CLOSED`), que não é erro do app.
- **Erro de acesso ao SharePoint mostra o motivo da Microsoft:** quando a leitura dos orçamentos é recusada (401/403), a mensagem traz o texto devolvido pela Microsoft e lembra de conferir a Sites.Read.All e o rótulo de confidencialidade do arquivo, em vez de afirmar que falta o consentimento.

## v38 (2026-12-14)

- **Início:** primeiro item do menu lateral, com a lista de obras. O seletor de obra saiu da barra de cima: para trocar de obra, volta-se ao Início e escolhe-se a obra. O logo também leva ao Início.
- **Orçamentos do SharePoint vêm do arquivo BD_Orçamentos.xlsx:** o app passa a ler a aba **Orçamento** do Excel **BD_Orçamentos**, na pasta da API (site controle-ti), no lugar da aba BD_Orcamento do arquivo que estava fixado pelo ID. O arquivo é achado pelo caminho na biblioteca (`BUDGET_SHEET_ITEM_ID` aceita o ID ou o caminho começando com "/").

## v37 (2026-12-14)

- **Menu lateral no estilo de segmentos:** cada módulo é um item com ícone e nome (Concorrências, Contratos, Medições, Aprovações, Consulta, Cadastros e configurações), com as abas dentro dele; o módulo da tela aberta fica destacado com a borda laranja. A barra ficou um pouco mais larga para os nomes caberem.

## v36 (2026-12-14)

- **Módulos do menu lateral viram grupos:** clicar no nome do módulo fecha ou abre as abas dele; o app lembra quais ficaram fechados.
- **O botão de recolher o menu fica dentro da barra lateral**, no topo; recolhida, a barra vira uma faixa estreita com o botão de mostrar.

## v35 (2026-12-14)

- Publica a v34: um teste de segurança intermitente (assinatura que por acaso começava com "x") barrou o build da v34 na Vercel. O teste foi corrigido; o app não mudou.

## v34 (2026-12-14, não publicada: build barrado pelo teste acima)

- **Botão para recolher o menu lateral**, ao lado do logo; o app lembra a escolha.
- **Menu em módulos:** **Concorrências** (Quadro de concorrências, Orçamento, Fora de escopo), **Contratos** (Contratos e aditivos, Estruturas), **Medições** (Medições de contratos), **Aprovações** (Minhas aprovações), **Consulta** (Fornecedores, IPs e Insumos da UAU) e **Cadastros e configurações** (De-para, Fluxos de aprovação, Integração ERP).
- **O quadro de concorrências é a tela principal:** ao entrar e ao abrir uma obra, o app abre o quadro (obra arquivada continua abrindo no orçamento, onde fica o Desarquivar).
- **Minhas aprovações:** os QCs em que é a vez do usuário decidir (com a etapa) e os contratos concluídos dos QCs em que ele aprovou a última etapa, ainda não enviados ao UAU.
- **Enviar ao UAU** passa a valer também para quem aprovou a última etapa do QC (além de quem gerencia contratos).
- A Consulta UAU virou duas telas, **IPs** e **Insumos**; o endereço antigo `/consulta-uau` abre os IPs.
- **Adiantamento de contrato:** a solicitação ganha a caixa "Contrato com adiantamento" (valor, data e CAP, padrão ADI0001; o adiantamento não passa do total). No "Enviar ao UAU", o contrato vai com adiantamento parcial e o adiantamento vira **pedido de compra de adiantamento** no UAU (um para materiais e outro para serviços), com cada item na proporção adiantamento ÷ total e o vínculo do IP no mês da data. Contrato já gravado no UAU pode receber o adiantamento depois; um envio que falhou no meio continua de onde parou.
- **Estruturas (torres e pavimentos):** nova tela no módulo Contratos para montar a estrutura da obra (nível = torre, item = pavimento) e gravá-la no UAU. Depois de gravada, não muda pelo app.
- **Medições:** novo módulo para medir os contratos gravados no UAU: período, estrutura opcional e, por serviço (IS), a quantidade ou o % do contratado. "Enviar ao UAU" grava o acompanhamento de cada serviço e a medição em aberto; aprovação e pagamento continuam no UAU. Por enquanto, quem gerencia contratos mede.
- Aditivos e distratos continuam só no app (o UAU não tem API para eles), também para contratos já gravados no UAU.
- **Banco:** rodar a migration `031_advance_structures_measurements.sql` na produção antes de usar o adiantamento, as estruturas e as medições.

## v33 — produção (2026-12-14)

- **Navegação na lateral, em módulos:** as abas saem da barra superior e vão para uma barra lateral fixa, agrupadas em **Obra** (Orçamento, Fora de escopo, Concorrências, Contratos e aditivos), **Cadastros** (Fornecedores, De-para, Consulta UAU) e **Configurações** (Aprovações, Integração ERP). A barra superior mantém o logo, o seletor de obra, tela cheia, usuário e Sair. Rotas, permissões e telas não mudaram.

## v32 — produção (2026-12-14)

- **Enviar ao UAU — valor vinculado em centavos para baixo:** os vínculos ficam no app com 4 casas decimais e eram arredondados para o centavo mais próximo no envio; um vínculo de R$ x,xx5 subia um centavo e passava do total do item, e o UAU recusava ("valor vinculado com o planejamento é maior que o valor total do item"). Agora o valor é cortado nos centavos e nunca passa do total.
- Teste do provider UAU cobre o caso.

## v31 — produção (2026-12-14)

- **Enviar ao UAU sem o planejamento Indireto:** o vínculo de cada IP passa a considerar só as partes do planejamento com produto e contrato maiores que zero. O Indireto do UAU (produto/contrato -3) é recusado pelo `CriarContrato`; antes, um IP que estava no Indireto e em outra parte (ex.: IP00102 na CTEST) era dado como "em mais de um serviço". IP que só existe no Indireto barra o envio com mensagem dizendo isso.
- Teste do provider UAU atualizado para o caso.

## v30 — produção (2026-12-14)

- **Enviar ao UAU:** a solicitação de contrato concluída ganha o botão "Enviar ao UAU", para quem gerencia contratos. Ele cria o contrato no UAU (`ContratoMaterialServico/CriarContrato`) com empresa e obra, fornecedor (código de pessoa), tipo de contrato (mesmos códigos CTD), objeto (código e título do QC), datas e itens (IS = serviço, IM = material; o controle sai serviço, material ou misto). O estágio fica em branco.
- **Vínculo com o planejamento:** cada IP já vinculado aos itens vai ao UAU no serviço do planejamento da obra em que ele está, com o valor em R$ do vínculo. O app lê o planejamento na hora (`Planejamento/ConsultarSaldoSIPlanejada`).
- **Sem envio pela metade:** IP fora do planejamento da obra, IP em mais de um serviço, obra sem a chave do UAU, fornecedor sem código de pessoa ou item que não é IS/IM barram o envio antes de gravar, com a mensagem na tela. Se o UAU recusar, a mensagem dele aparece e dá para corrigir e reenviar. O número do contrato do UAU fica gravado (selo "UAU nº") e o envio não se repete.
- O cliente UAU continua só de leitura, com uma única rota de gravação liberada: a de criar contrato.
- Para funcionar, o usuário de integração do UAU precisa de acesso à empresa/obra, consulta no OBPLNOBR e inclusão no OBCONT.
- Testes novos: API do envio (permissão, pendências, número gravado, sem repetir) e provider UAU (vínculo por IP, IP fora/duplicado no planejamento, recusa do UAU).

## v29 — produção (2026-12-09)

- **Validade da proposta a partir de hoje:** no link do fornecedor e no cartão do fornecedor no QC, o calendário não deixa escolher datas passadas e uma data anterior a hoje (horário de Brasília) mostra aviso e não é salva; o servidor também recusa. No cartão do QC, a validade já gravada de uma proposta antiga pode continuar; só a data nova precisa ser de hoje em diante.
- **Prazo de execução em dias úteis:** o campo passa a se chamar "Prazo de execução (dias úteis)" nas duas telas e aceita só números (até 4 dígitos); letras são ignoradas ao digitar e o servidor recusa texto. Prazos antigos gravados em texto (ex.: "30 dias após mobilização") aparecem só com o número.
- Testes novos: regras (`proposal-terms.test.ts`), API do link e do cartão do fornecedor, e o teste de tela do link de cotação.
- `verificar`: 294 testes do Vitest (9 pulados), 45 de tela e build.

## v28 — produção (2026-12-09)

- **Corrige o deploy da v27, que falhou na Vercel:** as variáveis novas de produção (`APP_URL`, `MAIL_SENDER`, `QUOTE_SESSION_SECRET`) entravam nos testes que rodam dentro do build e derrubavam 6 testes do link de cotação (o link saía com o endereço de produção e o cookie era assinado com outro segredo). Os testes (Vitest e Playwright) agora fixam essas variáveis vazias, como já faziam com as `MS_GRAPH_*`. Nenhuma mudança no app: o conteúdo é o da v27.
- Conferido com `verificar:vercel` simulando as variáveis de produção.

## v27 — não publicada (2026-12-09; o deploy falhou, ver v28)

- **E-mail do link de cotação pelo mesmo registro do Entra do SharePoint:** os convites e os códigos saem com as `MS_GRAPH_*` já cadastradas na Vercel (credencial federada, sem segredo novo). Basta somar a permissão de aplicativo **Mail.Send** a esse registro e informar a caixa remetente em `MAIL_SENDER`. Saem `MAIL_TENANT_ID`, `MAIL_CLIENT_ID` e `MAIL_CLIENT_SECRET`.
- O token da credencial federada passa a ser lido também nas chamadas do link do fornecedor (o envio do código usa o mesmo login da Microsoft).
- Mensagens claras quando falta o Mail.Send ou a caixa remetente não existe. Testes novos do envio (`mailer.test.ts`).
- `verificar`: 288 testes do Vitest (9 pulados), 45 de tela e build.

## v26 — produção (2026-12-09)

- **Link de cotação para os fornecedores do mapa** (mesma dinâmica do portal do Cadastro de Fornecedores): na aba **Fornecedores e condições** o comprador define a **data limite** e clica em **Enviar link** para cada fornecedor. O QC manda o convite por e-mail e mostra o link para copiar; a situação de cada um aparece na hora (link enviado, abriu o link, respondeu, prazo vencido). "Reenviar link" cancela o anterior.
- **O fornecedor, sem login:** abre o link, recebe um código de 6 dígitos no e-mail (10 min, 5 tentativas) e vê só os itens do mapa com descrição, unidade e quantidade — nunca o orçamento nem os concorrentes. Informa o unitário de cada item ou marca **Não possuo**, a observação por item, as condições comerciais (prazo, pagamento, reajuste, nº e validade da proposta) e anexa a **proposta em PDF**. Pode corrigir e reenviar até a data limite e enquanto o QC estiver em rascunho.
- **No mapa:** os preços entram direto, o fornecedor vira "Respondeu" com as condições preenchidas, a célula de item sem fornecimento mostra **não possui** (fora da comparação) e a proposta vai para a aba Anexos. Preço digitado pelo comprador numa célula "não possui" tira a marcação.
- Migration 030 (`quote_invites` e `supplier_proposal_items.unavailable`), validada em PGlite. Configuração do e-mail (registro novo do QC no Entra com Mail.Send) e variáveis em `qc-unita/docs/LINK_COTACAO.md`.
- `verificar`: 282 testes do Vitest (9 pulados), 45 de tela e build.

## v25 — dev (2026-12-09)

- **Login só com a conta Microsoft 365:** a tela de entrar passou a ser a tela Unità das outras ferramentas (Kit - Tela de Login Unità) com o botão **Entrar com Microsoft 365** (Kit - Login Microsoft, trilha B: o próprio Supabase faz o login, então as regras de acesso e os papéis não mudam). Saíram o e-mail e senha, o "esqueci minha senha" e a tela de redefinir senha (links antigos levam para a tela de entrar).
- Conta da Unità sem cadastro (ou inativa) no QC vê "Seu usuário ainda não tem acesso" e pode entrar com outra conta. Os erros que a Microsoft e o Supabase devolvem aparecem em português na tela.
- **Antes de liberar:** registro "Quadro de Concorrência" no Entra e provedor Azure no Supabase — passo a passo em `qc-unita/docs/LOGIN_MICROSOFT.md`. Sem isso ninguém entra.
- Sem migration. `verificar`: 256 testes do Vitest (9 pulados), 43 de tela e build.

## v24 — produção (2026-11-26)

- **Preenchimento mais rápido no mapa e na solicitação:** cada valor salvo no mapa regravava, um pedido por vez, o total de todos os preços (insumos × fornecedores) e apagava e reinseria todas as melhores condições. Num mapa de 30 insumos e 4 fornecedores eram mais de 130 idas ao Supabase em fila por campo. Agora só o que mudou é gravado, em paralelo. O recálculo reaproveita o mapa já lido para atualizar a solicitação, e a abertura do QC e da solicitação faz as leituras ao mesmo tempo (o orçamento grande vem em páginas paralelas).
- **Corrige erro ao salvar campos em sequência:** duas gravações seguidas no mapa podiam colidir na chave única das melhores condições e uma delas falhava.
- **Tela:** quantidade, %, fora de escopo e os demais campos do insumo entram na hora, com os totais recalculados no navegador. Salvar um campo não recarrega mais a lista de obras e de concorrências (elas recarregam ao serem abertas), e os campos da solicitação recarregam só a solicitação.
- Sem migration. `verificar`: 251 testes do Vitest (9 pulados), 41 de tela e build.

## v23 — produção (2026-11-26)

- **Solicitação acompanha o mapa na hora:** com a solicitação em rascunho, toda alteração do mapa (insumo criado ou removido, quantidade, preço, empresa escolhida, vencedora) já atualiza os itens dela, sem precisar de “Atualizar pelo mapa”. Corrige insumos criados no mapa que não apareciam na solicitação gerada antes deles. Trocar a vencedora cancela o rascunho da anterior e gera o da nova. Vale para quem gera solicitações (contract.manage).
- **Item do orçamento em cada linha:** cada linha da solicitação mostra de qual Item da EAP e composição do orçamento ela vem (pelos insumos referência). Insumo criado no mapa sem referência aparece como **fora do orçamento · criado no mapa**.
- Sem migration. `verificar`: 246 testes do Vitest (9 pulados), 41 de tela e build.

## v22 — produção (2026-11-26)

- **Solicitação de contrato liberada desde o rascunho do QC:** sem solicitação, a aba mostra os dados que ela precisa (empresa vencedora ou cotação escolhida, tipo de contrato, datas e responsáveis) para preencher ali mesmo. Ao salvar com tudo completo, a solicitação é gerada na hora e o QC é enviado para aprovação pela mesma tela. A geração automática vale só para QC em rascunho que nunca teve solicitação (depois de cancelar uma, gera-se pelo botão).
- Sem migration. `verificar`: 245 testes do Vitest (9 pulados), 41 de tela e build.

## v21 — produção (2026-11-26)

- **Envio para aprovação na Solicitação de contrato:** saiu o “Enviar para aprovação” do cabeçalho do QC. O envio passa a ser feito na aba **Solicitação de contrato** (botão **Enviar QC para aprovação**); no cabeçalho, o botão **Solicitação e envio** leva até a aba. Se ainda não houver solicitação, ela é gerada no envio, como antes.
- **Campos ocultáveis:** botão **Ocultar campos / Mostrar campos** na solicitação e **Ocultar / Mostrar** em cada bloco (informações gerais, projetos, escopo e critérios de medição). A escolha fica lembrada no navegador.
- **Linhas do contrato em destaque:** os itens vêm antes dos dados, com descrição maior, valores em negrito e linhas alternadas.
- O subtítulo da solicitação só diz “aprovada” quando o QC já foi aprovado.
- Sem migration. `verificar`: 245 testes do Vitest (9 pulados), 40 de tela e build.

## v20 — produção (2026-11-26)

- **Diretores aprovam os QCs uns dos outros:** a etapa “Diretor responsável” pode ser decidida pelo diretor do pedido ou por outro diretor (usuário ligado a outro diretor, com o papel da etapa). Quem não é diretor continua barrado. Vale para QCs e aditivos. A etapa mostra o selo **por outro diretor**.
- **Aviso ao dono do pedido:** quando outro diretor decide, o aviso é montado (QC, etapa, diretor dono, quem decidiu e a decisão) e fica numa caixa de saída (`server/application/notifications.ts`). **O envio do e-mail ainda não existe:** o meio de envio será definido depois e ligado ali.
- Sem migration. `verificar`: 245 testes do Vitest (9 pulados), 38 de tela e build.

## v19 — dev (2026-11-26)

- **Aditivo — mudar o R$ unitário:** botão **Mudar unitário** em cada item do contrato. A linha é duplicada: a original fica **zerada** (todo o saldo vigente reduzido ao preço contratado, guardando o histórico do unitário original) e a linha duplicada recebe o **saldo, editável**, com o novo unitário e os vínculos de planejamento.
- **Aditivo sem insumo novo:** saiu o “Incluir item novo”; o servidor recusa item sem origem no contrato. Acréscimo e redução em item do contrato usam sempre o preço contratado (o novo unitário só existe pela linha duplicada). Remanejamento (+ e −) e distrato continuam iguais.
- Sem migration. `verificar`: 244 testes do Vitest (9 pulados), 38 de tela e build.

## v18 — dev (2026-11-26)

- **Solicitação de contrato dentro do QC:** aba nova **Solicitação de contrato** no QC, ao lado de Mapa, Fornecedores e Dados. Os aditivos e distratos continuam na tela de Contratos (o contrato abre direto nos aditivos e tem o botão **Solicitação no QC**).
- **Antes da aprovação do quadro:** a solicitação pode ser gerada a partir da revisão corrente, com vencedora (ou cotação escolhida), tipo de contrato e datas. Ela também é gerada automaticamente ao enviar o QC para aprovação. Em rascunho, os itens acompanham o mapa: são refeitos no envio do QC e pelo botão **Atualizar pelo mapa**, mantendo a especificação, o % de retenção e os vínculos editados de itens que não mudaram. **Enviar e concluir** só libera depois do QC aprovado.
- **Vínculos de planejamento editáveis depois do envio:** botão **Editar** nos vínculos (IP · Qtd) de cada item, também com o contrato concluído. A soma precisa fechar com a quantidade do item e as referências do item não mudam. Papel novo **Planejamento** com a permissão `contract.planning` (o administrador também a tem).
- **Migration 029** (`029_contract_planning.sql`): papel e permissão do Planejamento; os vínculos podem ser gravados em contrato concluído (cancelado continua travado). Validada no PGlite. **Rodar no Supabase antes de liberar.**
- `verificar`: 244 testes do Vitest (9 pulados), 37 de tela e build.

## v17 — dev (2026-11-26)

- **Nova concorrência e "Adicionar linhas" do QC:** saiu a coluna de caixas de marcação da lateral do orçamento. A verba é escolhida direto na linha: digitar o **% a consumir** coloca a linha no QC (o campo mostra o % ainda livre); vazio ou 0 tira. No Item ou composição, o % vale para todos os insumos abaixo.
- **Mapa:** teste de regressão confirma que mudar o % material ou o % equipamento não mexe no R$ unitário, nos totais, na melhor condição nem na cotação escolhida.
- **Solicitação de contrato — Materiais globais:** com % de material no QC, a tabela de itens ganha a linha fixa **Materiais globais**. Ela soma o material de cada linha (total da linha × % material), mostra os IPs vindos dos vínculos dos itens e o rodapé separa serviço e materiais. O total do contrato não muda.
- Sem migration. `verificar`: 242 testes do Vitest (9 pulados), 35 de tela e build.

## v16 — produção (2026-11-26)

- **Nova concorrência:** botão **Ocultar campos / Mostrar campos** esconde o objeto, o tipo e a origem do pedido para dar espaço à árvore de % a consumir. Data e diretor continuam visíveis; se faltar algum campo oculto ao criar, eles voltam a aparecer.
- **Fora de escopo:** o QC passa a ser opcional ("Sem concorrência"); "Insumo cadastrado" passa a se chamar **Insumos do Orçamento**; o **Insumo livre** só aceita insumos do cadastro do ERP (UAU); o **vínculo de planejamento (IP)** é obrigatório.
- **Mapa — Adicionar insumo:** o insumo livre também só vem do cadastro do ERP; o vínculo de planejamento é obrigatório (IP manual ou insumos referência, de onde o IP é herdado), também ao editar; a falta de quantidade (vazia ou zero) aparece em aviso junto do botão e o campo ganhou moldura.
- Sem migration. `verificar`: 237 testes do Vitest (9 pulados), 35 de tela e build.

## v15 — dev (2026-11-13)

- **Pedido do QC:** na criação da concorrência, o solicitante informa três campos obrigatórios. Na aba Dados eles podem ser trocados enquanto o QC está em rascunho:
  - **material ou mão de obra**;
  - a **origem** (obra ou Suprimentos);
  - o **diretor aprovador** (RT, SR…). Os diretores não ficam presos às obras.
  Os três escolhem o fluxo de aprovação, mostrado na tela com as etapas, e aparecem no cabeçalho do QC.
- **Fluxos de aprovação configuráveis** (tela nova **Aprovações**). Um fluxo por tipo de solicitação:
  - **contratação**;
  - **desvio de custo ou quantidade**: entra sozinho no fim do plano quando alguma linha do mapa tem desvio;
  - **aditivo/distrato**;
  - **aditivo de prazo**: só nova data, sem itens.
- Cada fluxo vale para a origem, o tipo e o diretor (vazio = qualquer), e o mais específico vence. Cada etapa tem papel, alçada mínima e pode ser a **etapa do diretor do pedido**: com usuário ligado, só esse diretor decide.
- Todos consultam a tela Aprovações; só o administrador cadastra. Os fluxos iniciais repetem as etapas atuais, e os de contratação de serviço (RT e SR) têm o diretor no fim. Os aprovadores definitivos serão cadastrados na tela.
- **Aditivos em etapas:** o aditivo, o distrato e o aditivo de prazo passam pelas etapas do fluxo, mostradas no cartão do aditivo, e só ficam aprovados na última. Os enviados antes continuam com a decisão única.
- Banco: migration `028_approval_flows.sql`:
  - diretores e fluxos, com os fluxos iniciais;
  - pedido no QC;
  - etapas dos aditivos.
  Rodar no Supabase antes de liberar, depois da 025, 026 e 027.

## v14 — dev (2026-11-13)

- **Fora de escopo ligado ao QC:**
  - toda solicitação fora de escopo aponta a concorrência (QC) a que se refere. O campo é obrigatório na tela quando a obra tem concorrências, e a lista mostra o link para o QC;
  - no **mapa de cotação**, cada insumo ganhou **Quant. FE** e **Unit. FE**. Insumo sem referência do orçamento já vem 100% fora de escopo; no insumo orçado, digita-se só a parte nova. Unit. FE é o preço contratado;
  - o rodapé do mapa mostra o fora de escopo e o total e o resultado **sem** fora de escopo, além dos totais **com** ele;
  - as linhas fora de escopo dos mapas aparecem sozinhas na aba **Fora de escopo**, em "Apontados nos QCs", com link para o QC de origem, e entram no total da obra.
- **Desvio por linha:** o mapa marca na própria linha **desvio de preço** (preço contratado acima do unitário orçado) e **desvio de quantidade** (quantidade dentro do escopo acima da orçada), nunca por pacote ou Item da EAP. Desvio é diferente de fora de escopo: vale para insumos que estão no orçamento.
- Banco: migration `027_qc_out_of_scope.sql`:
  - coluna de quantidade fora de escopo no insumo do mapa, copiada para a nova revisão;
  - ligação do lançamento ao QC.
  Rodar no Supabase antes de liberar, depois da 025 e da 026.

## v13 — dev (2026-11-13)

- **Contrato sem assinatura e sem ERP:** a aprovação acontece no QC, então a solicitação de contrato passa direto a **Concluído** ao clicar em **Enviar e concluir**. Saíram os botões **Registrar assinatura** e **Enviar ao ERP** e as rotas deles (não há API de contrato na UAU). Contratos antigos "No ERP" ou "Assinado" aparecem como Concluído e continuam aceitando aditivos.
- **Aditivo com acréscimo e redução (remanejamento):** no mesmo aditivo, cada item do contrato pode **acrescentar (+)** ou **reduzir (−)**. Exemplo: zerar uma linha (botão **zerar**) e acrescentar a quantidade em outra linha ou num item novo. A redução:
  - usa o preço contratado;
  - não passa da quantidade vigente do item nem da de cada IP.
- O aditivo mostra acréscimos, reduções e o líquido; o líquido é o que entra no contrato. A transferência de saldo é digitada pelo usuário, sem cálculo automático.
- Simulado: o cenário "contrato assinado" virou "contrato concluído".
- Banco: migration `026_addendum_reduce_lines.sql` (só a regra de sinal dos itens do aditivo). Rodar no Supabase antes de liberar. Também é preciso rodar a `025` da v12.

## v12 — dev (2026-11-12)

- **Custos fora de escopo:** aba nova **Fora de escopo** na obra, entre Orçamento e Concorrências, para lançar o que a obra precisa e que não está previsto no orçamento. Cada lançamento recebe um número da obra (FE-001, FE-002…) e guarda:
  - insumo (do cadastro ou livre), unidade, quantidade e custo unitário (total = quantidade × unitário);
  - data, **motivo** e **justificativa** obrigatória;
  - quem solicitou e, se quiser, o Item da EAP do orçamento vigente e o IP.
- A tela mostra:
  - o total fora de escopo;
  - o peso sobre o orçamento vigente, em destaque acima de 5%;
  - o orçamento + fora de escopo;
  - o resumo por motivo e por Item da EAP;
  - a lista com busca e filtro por motivo, com editar e excluir.
- Lançam Administrador, Suprimentos e Engenharia (permissão nova `out_of_scope.manage`, dada aos papéis que mantêm o orçamento); os demais só consultam. Tudo fica na auditoria.
- Por enquanto os lançamentos ficam à parte: não entram no comprometido do orçamento nem nas concorrências.
- Banco: migration `025_out_of_scope_costs.sql`. Rodar no Supabase antes de liberar.

## v11 — produção (2026-11-03)

- Simulado: os fornecedores passam a ser escolhidos entre empresas de obra (construtora, engenharia, concreto, terraplenagem, materiais de construção…), com CND válida. Em ordem alfabética pura, o cadastro da UAU fazia o simulado usar cartórios ("1 TABELIAO DE PROTESTO…") e lojas de filtros.

## v10 — produção (2026-11-03)

- **Excluir obra (administrador):** botão no orçamento da obra e na lista de arquivadas. Apaga a obra de vez, com orçamentos, concorrências, contratos, aditivos e anexos (também os arquivos). Para confirmar, digita-se o número da obra; o botão só libera com o número certo. Fica um registro da exclusão na auditoria. As travas de revisão congelada e de contrato enviado não impedem a exclusão, mas continuam valendo para o uso normal.
- **Gerar simulado (administrador):** no orçamento da obra. Apaga as concorrências, contratos e anexos da obra (a obra e o orçamento ficam) e cria uma concorrência em cada estágio, a partir do orçamento dela: em cotação (convite; propostas com cotação escolhida em andamento), em aprovação parada em cada alçada ativa, reprovada, aprovada, cotação escolhida com uma solicitação por empresa, solicitação enviada, contrato assinado, aditivo aguardando e aprovado, distrato, solicitação cancelada e contratado com nova revisão. Cada cenário passa pelas mesmas regras das telas; o andamento aparece cenário a cenário, com o link de cada QC.
- Banco: migration `024_purge_work.sql` (função `qc_purge_work`, só para o servidor) — rodar no Supabase antes de liberar.

## v09 — produção (2026-11-03)

- **Segurança — edição só da revisão aberta:** as rotas de preço, item, fornecedor e escolha manual conferiam a permissão e a trava na revisão da URL, mas aceitavam ids de outra revisão. Com a URL de um rascunho dava para alterar preços de um QC em aprovação (ou já aprovado). Agora todo item ou fornecedor informado precisa ser da revisão da URL.
- **Quantidade e preço negativos recusados pela API:** a tela já bloqueava, mas uma chamada direta gravava, por exemplo, quantidade −1000, baixando o total do fornecedor e a alçada de aprovação.
- **Modo demonstração voltou a abrir:** as CNDs dos fornecedores de exemplo tinham data fixa; em 01/11/2026 a da vencedora do Contrapiso venceu, a carga dos exemplos falhava e, com ela, os testes (o `verificar` bloqueava qualquer envio). As datas agora são relativas a hoje. A produção (Supabase) não era afetada.
- **Mapa acima de 1.000 linhas:** no Supabase, insumos, preços, vínculos e referências do QC eram lidos de uma vez e o PostgREST corta em 1.000; com, por exemplo, 200 insumos × 6 fornecedores os preços excedentes sumiam calados e o recálculo gravava totais errados. Agora vêm em páginas, assim como o comprometido da obra e a conferência de linhas na reimportação do orçamento (obra grande deixava linhas antigas para trás).
- **Aprovação pela cotação escolhida:** com empresa escolhida por insumo, a vencedora única fica opcional; para enviar, todo insumo com quantidade precisa de empresa que cotou o preço e com CND válida (antes só a CND da vencedora era conferida). A alçada usa o total escolhido e a aba Aprovações mostra a divisão por empresa.
- **Comprometido e verba pela cotação escolhida:** o valor contratado de cada insumo (comprometido da obra) passa a ser o da empresa escolhida. Cada solicitação de contrato gerada recebe a verba dos seus insumos — antes cada uma levava a verba do QC inteiro e a economia de cada contrato saía inflada.
- **Linhas de outra obra:** puxar linhas para o QC aceitava linha do orçamento de outra obra (com o saldo calculado contra os compromissos errados). Agora só da mesma obra.
- **Número da solicitação:** passa a ser o maior da obra + 1 (pela contagem, uma falha na sequência repetia um número) e, se dois pedidos simultâneos colidirem, tenta de novo com o próximo em vez de dar erro. Se a gravação dos itens falhar, o cabeçalho é desfeito para não bloquear a empresa.
- Telas: erro de validação diz o motivo (ex.: "Percentual deve estar entre 0% e 100%", antes só "Dados inválidos."); valor recusado num campo numérico fica em vermelho com o motivo, em vez de voltar calado ao anterior; % no mapa limitado a 100%; remover fornecedor avisa quantos insumos da cotação escolhida ficam sem empresa; botão de remover com o nome do fornecedor.
- README e manual atualizados. Testes de regressão para cada correção.

## v08 — produção (2026-10-30)

- **Cotação escolhida** no mapa de cotação: cada preço tem uma caixa de seleção para escolher com qual fornecedor o insumo será contratado (um fornecedor por insumo; marcar outro troca a escolha, desmarcar tira o insumo). Assim a mesma concorrência pode ter mais de uma empresa vencedora. A nova coluna "Cotação escolhida", à direita da Melhor condição, mostra fornecedor, R$ unit., R$ total e vs. orçado de cada insumo; no rodapé, o total, quantos itens e quantas empresas, e o resultado contra a verba quando todos os insumos tiverem escolha. A escolha não muda a melhor condição, a vencedora indicada nem a aprovação, e acompanha a nova revisão.
- **Uma solicitação de contrato por empresa escolhida**: no QC aprovado com cotação escolhida, "Gerar solicitação de contrato" cria uma solicitação para cada empresa, só com os insumos escolhidos para ela (insumos sem escolha ficam de fora e são anotados nas observações). Se uma for cancelada, o botão volta e gera só a que falta. A tela do QC mostra um botão para cada solicitação ativa. Sem cotação escolhida nada muda: uma solicitação com a vencedora indicada. Cancelar uma solicitação enviada não tira a concorrência de "contratada" enquanto houver outra enviada.
- **Engenheiro e suprimentos responsáveis** em Dados do QC passam a ser digitados (não são mais escolhidos numa lista de usuários). Os QCs existentes ficam com o nome de quem estava indicado.
- A coluna **IP** (vínculo PL) saiu do mapa de cotação, porque um insumo pode ter vários vínculos. Os IPs continuam no diálogo de referências do insumo e na solicitação de contrato.
- Banco: migration `023_item_choice_owner_names.sql` (rodar no Supabase antes de liberar). Ela também troca a regra "uma solicitação ativa por concorrência" por "uma por concorrência e empresa".

## v07 — produção (2026-10-22)

- Botão **Tela cheia** no topo, no mesmo esquema da apresentação de obras (`toggleFullscreen`): o app ocupa a tela inteira; o mesmo botão (ou Esc) sai. Em telas menores aparece só o ícone, para as abas continuarem cabendo.
- Manual: tela cheia e a aba De-para no mapa das telas.

## v06 — produção (2026-10-22)

- Concorrência só com o orçamento 100% completo: toda linha com vínculo de planejamento (IP do cadastro da UAU) e todo Item com nome. Enquanto faltar algo, o orçamento e a nova concorrência mostram o aviso "Orçamento incompleto" (quantas linhas sem IP e quais Itens sem nome), o botão Nova concorrência fica bloqueado e o servidor recusa a criação.
- O IP não é mais preenchido com o código do item: linha sem IP no SharePoint, no de-para ou escolhido na obra fica sem IP (inclusive no indireto aberto).
- Manual de uso atualizado (de-para, indireto aberto, orçamento completo para concorrência).

## v05 — produção (2026-10-22)

- Orçamento com mais de 1.000 linhas: a leitura das linhas no Supabase agora vem em páginas. Antes, só as 1.000 primeiras apareciam e o resto (na U050C, o item 16 com o indireto aberto e parte do item 15) ficava sem insumos na tela.
- Indireto: cada aba vai para o item do orçamento com o mesmo tipo de custo na descrição da UAU (M.O.I (PJ), M.O.I (CLT), M.O.D…), e não só pelo código da aba "Total Indiretos". Na U050C o arquivo trazia CLT e PJ trocados entre 16.05 e 16.06.

## v04 — produção (2026-10-22)

- Testes de regras e API isolados do ambiente: no build da Vercel (VERCEL_ENV=production) o modo demonstração era bloqueado e 27 testes falhavam, impedindo a publicação da v03.

## v03 — (2026-10-22, build da Vercel falhou; publicada junto com a v04)

- Atalho `Abrir QC local.bat` para subir o app local.
- Portão de regressão: `npm run verificar`, hook pre-push e build da Vercel.
- Testes de tela (E2E) com Playwright: 20 testes dos fluxos principais.
- De-para do orçamento (tela **De-para**, quem mantém o cadastro): nome e IP por Item da EAP e IP por insumo do indireto. O nome troca o "Item 02" genérico; o IP do Item vai para todas as linhas abaixo dele a cada versão do orçamento do SharePoint. Nome e IP dados na obra continuam valendo sobre o de-para. Migration 022.
- Indireto aberto: **Importar indireto (Excel)** no orçamento das obras do SharePoint lê o arquivo de custo indireto da obra e troca o indireto fechado de cada item pelos insumos abertos, já com o IP do de-para. O indireto fica guardado e volta a cada **Atualizar dados**.
- Textos sem "planilha": "Atualizar dados", "Importar do SharePoint" etc. (telas, mensagens e manual).
- Testes: 178 de regras/API e 22 de tela.

## v02 — produção (2026-10-15)

- Insumos do mapa separados dos insumos referência (ligação N:N): IP herdado das referências e "Sem Fornecedor" como opção. Abas: Vínculos e insumos → Mapa → Fornecedores → Dados.
- Orçamento:
  - filtros por coluna como no Excel, valendo para toda a árvore;
  - IP manual por linha;
  - nome dos Itens editável;
  - todo nível com dependentes totaliza os de baixo.
- Planilha de orçamentos:
  - aba `BD_Orcamento`;
  - diagnóstico do 404;
  - PrecoItem vazio não zera mais a linha.
- UAU: todos os IPs do cadastro, cadastro de insumos sincronizado e tela Consulta UAU.
- Arquivar obra (administrador): a obra sai das listas sem apagar nada.
- Ajustes visuais: orçamento compacto, cabeçalho do mapa e "Enviar ao ERP" oculto.
- Manual de uso em `qc-unita/docs/MANUAL_DE_USO.html`.
- Banco: migrations 017 a 021. Rodar no Supabase antes de liberar.

## v01 — produção (2026-10-13)

- Estado publicado no `main` até o commit 555e087: obra nova pela UAU com o orçamento da planilha do SharePoint, fornecedores da UAU, aditivos e distratos item a item.
