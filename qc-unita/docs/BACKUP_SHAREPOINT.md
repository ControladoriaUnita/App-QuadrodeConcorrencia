# Backup das concorrências no SharePoint

Cada concorrência (QC) é gravada também numa pasta do SharePoint. Essa pasta é uma fonte de armazenamento separada do banco do app (Supabase): se o banco perder dados, eles continuam lá.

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
```

- O nome da pasta do QC é fixado no primeiro envio. Se o título mudar depois, a pasta continua com o nome antigo.
- Os arquivos são substituídos a cada envio, e o SharePoint guarda as versões anteriores (Histórico de versões do arquivo).
- O JSON tem tudo o que é preciso para reconstruir o QC no app. A tela de restaurar ainda não existe.

## Quando grava

- **A cada alteração.** Gatilhos no banco (migration 038) colocam o QC na fila (`backup_queue`) sempre que algo ligado a ele muda. Depois de cada gravação, a API envia os QCs da fila sem atrasar a resposta.
- **Rotina diária**, às 03:00 de Brasília (`vercel.json` → `crons`). Ela confere todos os QCs e só envia o que mudou (o conteúdo é comparado pelo hash). Também reenvia o que falhou. Cada rodada dura até 40 s; o que sobrar fica para a próxima, começando pelos QCs conferidos há mais tempo.
- **Botão "Enviar tudo agora"** na tela Configurações › Backup SharePoint (só o administrador). Faz uma rodada completa.

Se o SharePoint estiver fora do ar, o app continua funcionando e o QC fica na fila. Os erros aparecem na tela do backup.

## Configuração (uma vez)

### 1. Banco

Rodar `supabase/migrations/038_backup_sharepoint.sql` no Supabase de produção. A própria migration já coloca todos os QCs existentes na fila.

### 2. Permissão de escrita no SharePoint (Entra ID)

O registro do app no Entra (o mesmo das variáveis `MS_GRAPH_*`, usado para os orçamentos e os e-mails) hoje só lê o SharePoint (`Sites.Read.All`). Para gravar só no site do backup:

1. No portal do Entra, abra **Registros de aplicativo** › o registro do QC › **Permissões de API** › **Adicionar** › Microsoft Graph › **Permissões de aplicativo** › `Sites.Selected`. Depois clique em **Conceder consentimento do administrador**. A permissão `Sites.Read.All` continua como está.
2. Libere a escrita no site `intra-controladoria`. Um administrador do SharePoint pode fazer isso de uma destas formas:
   - **PnP PowerShell:**
     ```powershell
     Connect-PnPOnline -Url https://unitaengenharia.sharepoint.com/sites/intra-controladoria -Interactive -ClientId <app do PnP>
     Grant-PnPAzureADAppSitePermission -AppId <MS_GRAPH_CLIENT_ID> -DisplayName "Quadro de Concorrência" -Site https://unitaengenharia.sharepoint.com/sites/intra-controladoria -Permissions Write
     ```
   - **Graph Explorer**, com uma conta que tenha `Sites.FullControl.All`:
     1. `GET https://graph.microsoft.com/v1.0/sites/unitaengenharia.sharepoint.com:/sites/intra-controladoria?$select=id` para pegar o `id` do site.
     2. Envie:
        ```
        POST https://graph.microsoft.com/v1.0/sites/<id do site>/permissions
        { "roles": ["write"], "grantedToIdentities": [{ "application": { "id": "<MS_GRAPH_CLIENT_ID>", "displayName": "Quadro de Concorrência" } }] }
        ```

### 3. Vercel

Crie a variável `CRON_SECRET` com um valor aleatório longo. A Vercel manda esse valor na chamada da rotina diária. Sem a variável, a rotina é recusada, mas o envio a cada alteração e o botão continuam funcionando.

### 4. Tela

Em **Cadastros e configurações › Backup SharePoint**, o link da pasta já vem preenchido. A pasta é a 12 - Banco de Dados › 01 - Gestão de Contratos, no site intra-controladoria. Clique em **Testar e salvar**: o app grava um `LEIA-ME.txt` na pasta. Se der certo, o backup está ligado. Depois clique em **Enviar tudo agora** para gravar os QCs que já existem (ou espere a rotina diária).

Se o teste falhar com "A Microsoft recusou…", o passo 2 ainda não está completo.

## Trocar de pasta

Salvar outro link faz tudo subir de novo na pasta nova. A pasta antiga fica como está.
