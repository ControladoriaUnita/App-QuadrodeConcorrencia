# Backup no SharePoint

Cada concorrência (QC), medição, processo do Assistente de Pagamentos, aditivo, distrato e custo fora de escopo é gravado também numa pasta do SharePoint, separado por obra. Essa pasta é uma fonte de armazenamento separada do banco do app (Supabase): se o banco perder dados, eles continuam lá.

## O que vai para a pasta

```
<pasta escolhida>\
  LEIA-ME.txt
  <obra> - <nome da obra>\
    QC-0012 - <título>\
      QC-0012.json        tudo: cada revisão (mapa, insumos referência, fornecedores, preços, verbas e IPs,
                          aprovações), contratos, itens e vínculos de IP, aditivos e as aprovações deles, medições,
                          anexos (lista), links de cotação, custos fora de escopo e o histórico completo
      QC-0012.xlsx        o mesmo para leitura: Resumo, Mapa, Verbas e IPs, Fornecedores, Aprovações,
                          Contratos, Itens do contrato, Aditivos, Anexos
      Historico.xlsx      todas as alterações, campo a campo (quando, quem, o quê, de → para)
      Anexos\             arquivos anexados ao QC, às revisões e às propostas
        Removidos\        anexos apagados no app (nada é apagado no SharePoint)
      Contrato\SC-...\    PDF do fluxo de aprovação e anexos da solicitação e dos aditivos
      APAGADO NO APP.txt  só se o QC for apagado no app: quando e por quem
    Medições\Contrato <nº no UAU>\Medição 01\
    Assistente de Pagamentos\AP-001\
    Aditivos\SC-... - Aditivo 01\
    Distratos\SC-... - Distrato 01\
    Fora de escopo\FE-001\
```

- Cada pasta dos módulos tem o JSON completo, o Excel (resumo, itens, aprovações, anexos), o `Historico.xlsx`, os `Anexos\` e a marca de apagado, como no QC. Rascunhos também entram.
- O aditivo e o distrato continuam também dentro da pasta do QC: ela segue completa sozinha.
- Se um rascunho for apagado e o número dele for usado de novo, o registro novo ganha outra pasta, com um código entre parênteses no nome.
- O orçamento da obra não entra: a fonte dele é a planilha ou o UAU.
- O nome da pasta do QC é fixado no primeiro envio. Se o título mudar depois, a pasta continua com o nome antigo.
- Os arquivos são substituídos a cada envio, e o SharePoint guarda as versões anteriores (Histórico de versões do arquivo).
- O JSON tem tudo o que é preciso para reconstruir o QC no app. A tela de restaurar ainda não existe.

## Quando grava

- **A cada alteração.** Gatilhos no banco (migrations 038 e 041) colocam o registro na fila (`backup_queue`) sempre que algo ligado a ele muda. Depois de cada gravação, a API envia os registros da fila sem atrasar a resposta.
- **Rotina diária**, às 03:00 de Brasília (`vercel.json` → `crons`). Ela confere todos os registros e só envia o que mudou (o conteúdo é comparado pelo hash). Também reenvia o que falhou. Cada rodada dura até 40 s; o que sobrar fica para a próxima, começando pelos conferidos há mais tempo.
- **Botão "Enviar tudo agora"** na tela Configurações › Backup SharePoint (só o administrador). Faz uma rodada completa.

Se o SharePoint estiver fora do ar, o app continua funcionando e o registro fica na fila. Os erros aparecem na tela do backup.

## Configuração (uma vez)

### 1. Banco

Rodar `supabase/migrations/038_backup_sharepoint.sql` no Supabase de produção. A própria migration já coloca todos os QCs existentes na fila.

Depois, rodar `041_backup_modules.sql` (medições, pagamentos, aditivos, distratos e fora de escopo) **antes** de publicar a versão que a usa: sem ela, o backup inteiro para, inclusive o dos QCs. Ela também coloca na fila o que já existe.

### 2. Permissão de escrita no SharePoint (Entra ID)

O registro do app no Entra é o mesmo das variáveis `MS_GRAPH_*`, usado também para os orçamentos e os e-mails. Ele precisa poder gravar no SharePoint:

1. No portal do Entra, abra **Registros de aplicativo** › o registro do `MS_GRAPH_CLIENT_ID` › **Permissões de API** › **Adicionar uma permissão** › Microsoft Graph › **Permissões de aplicativo** › `Sites.ReadWrite.All`.
2. Clique em **Conceder consentimento do administrador**. A permissão leva alguns minutos para valer.

Decisão de 2026-12-21: `Sites.ReadWrite.All` porque se configura só no Entra. Ela deixa o app gravar em qualquer site, mas o app só grava na pasta escolhida na tela. Para restringir a um site só, troque por `Sites.Selected` e libere a escrita no site com uma conta de administrador:

```
POST https://graph.microsoft.com/v1.0/sites/<id do site>/permissions
{ "roles": ["write"], "grantedToIdentities": [{ "application": { "id": "<MS_GRAPH_CLIENT_ID>", "displayName": "Quadro de Concorrência" } }] }
```

O app não muda em nenhum dos dois casos.

### 3. Vercel

Crie a variável `CRON_SECRET` com um valor aleatório longo. A Vercel manda esse valor na chamada da rotina diária. Sem a variável, a rotina é recusada, mas o envio a cada alteração e o botão continuam funcionando.

### 4. Tela

Em **Cadastros e configurações › Backup SharePoint**, o link da pasta já vem preenchido. A pasta é a 12 - Banco de Dados › 01 - Gestão de Contratos, no site intra-controladoria. Clique em **Testar e salvar**: o app grava um `LEIA-ME.txt` na pasta. Se der certo, o backup está ligado. Depois clique em **Enviar tudo agora** para gravar os QCs que já existem (ou espere a rotina diária).

Se o teste falhar com "A Microsoft recusou…", o passo 2 ainda não está completo ou a permissão ainda não começou a valer (espere alguns minutos).

## Trocar de pasta

Salvar outro link faz tudo subir de novo na pasta nova. A pasta antiga fica como está.
