# Link de cotação para fornecedores — configuração

Desde a v26 o comprador envia, na aba **Fornecedores e condições** do QC, um link de cotação para cada
fornecedor do mapa. O fornecedor abre o link, recebe um código de 6 dígitos no e-mail, informa o preço
unitário (ou "Não possuo") de cada insumo, as condições comerciais e anexa a proposta em PDF. Os preços
entram direto no mapa.

## 1. Banco (Supabase)

- [ ] Rodar `supabase/migrations/030_quote_portal.sql` no SQL Editor (tabela `quote_invites` e o
      "Não possuo" nos preços).

## 2. Permissão de e-mail no registro que já existe

O QC envia os e-mails pelo **mesmo registro do Entra que lê os orçamentos no SharePoint** (variáveis
`MS_GRAPH_TENANT_ID` / `MS_GRAPH_CLIENT_ID` já cadastradas na Vercel, com a credencial federada). Não há
registro novo nem segredo novo; só falta a permissão:

- [ ] Entra → **Registros de aplicativo** → o app do QC (o mesmo do SharePoint) → **Permissões de API →
      Adicionar → Microsoft Graph → Permissões de aplicativo → Mail.Send** → *Conceder consentimento do administrador*.
- [ ] Recomendado (TI): limitar o envio à caixa remetente com uma *Application Access Policy* do Exchange,
      para o app não poder enviar em nome de outras caixas.
- [ ] Caixa remetente definida (ex.: `suprimentos@unitaengenharia.com.br`): ______________________

## 3. Variáveis na Vercel (Production)

| Variável | Valor |
|---|---|
| `MAIL_SENDER` | a caixa remetente |
| `QUOTE_SESSION_SECRET` | 32+ caracteres aleatórios (ex.: `openssl rand -base64 48`) |
| `APP_URL` | `https://quadro-de-concorrencia.vercel.app` |

As `MS_GRAPH_*` continuam como estão. Sem `MAIL_SENDER` (ou sem o Mail.Send) o QC gera o link mas avisa
que o e-mail não saiu; o comprador pode copiar o link, mas o fornecedor não recebe o código para entrar.
Sem `QUOTE_SESSION_SECRET` o fornecedor não consegue entrar.

## 4. Teste antes de avisar a equipe

- [ ] Enviar um link para um e-mail próprio, abrir num navegador anônimo, pedir o código e entrar.
- [ ] Marcar "Não possuo" num item, preencher os demais e enviar: o mapa mostra os preços e "não possui".
- [ ] Anexar um PDF: aparece na aba Anexos do QC como proposta do fornecedor.
- [ ] "Reenviar link" cancela o anterior (o link antigo mostra "Link inválido ou cancelado").

## Regras

- O link vale até a **data limite** (23:59 de Brasília). Mudar a data limite vale para todos os links do QC.
- Só altera enquanto o QC está em **rascunho**; depois de enviado para aprovação o link fica só para consulta.
- O fornecedor nunca vê o orçamento da Unità nem os preços dos concorrentes.
- Item "Não possuo" fica sem preço e fora da comparação; se o comprador digitar um preço na célula, a marcação sai.
