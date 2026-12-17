# Login com a conta Microsoft — configuração do QC

Desde a v25 o QC só aceita entrar com a conta Microsoft 365 da Unità (Kit - Login Microsoft, **trilha B**:
provedor Azure do próprio Supabase). Não existe mais e-mail e senha.

> **Situação:** ligado em produção e testado em 17/12/2026. Os passos abaixo servem para refazer ou conferir.
> Se o segredo do Entra vencer, **ninguém consegue entrar**: gere outro e troque o Secret Value no Supabase.

## 1. Registro no Entra — "Quadro de Concorrência"

Seguir `Kit - Login Microsoft/1-registrar-no-entra.md`:

- [ ] Novo registro **Quadro de Concorrência**, locatário único (só contas da Unità).
      Só a conta proprietária do registro consegue editá-lo (veja em **Proprietários**).
- [ ] URI de redirecionamento (Web) = Callback URL do Supabase do QC:
      `https://jsqgfrvqyyiebgeidcuo.supabase.co/auth/v1/callback`
- [ ] Segredo do cliente com validade de 24 meses. Vencimento: ____/____/______
- [ ] **Configuração do token → declarações opcionais do Token de ID: `email` e `xms_edov`.**

## 2. Supabase do QC (projeto jsqgfrvqyyiebgeidcuo)

**Authentication → Sign In / Providers → Azure**

| Campo | Valor |
|---|---|
| Enabled | ligado |
| Application (client) ID | o ID do aplicativo do registro acima |
| Secret Value | o **Valor** do segredo |
| Azure Tenant URL | `https://login.microsoftonline.com/<ID do locatário da Unità>` (**sem** `/v2.0` no fim: o Supabase acrescenta sozinho, e repetido quebra o login) |

- [ ] **Allow new users to sign up = ligado** (quem entra pela primeira vez cai em "Aguardando liberação").
- [ ] **URL Configuration** → Site URL `https://quadro-de-concorrencia.vercel.app`; Redirect URLs: `https://quadro-de-concorrencia.vercel.app/**`
      e, para testar o login no computador, `http://localhost:5173`.

## 3. Testes antes de avisar a equipe

- [ ] Pessoa cadastrada entra com a Microsoft e vê as mesmas obras e telas de antes.
- [ ] Quem já tinha usuário no Supabase aparece em Authentication → Users com as identidades **email + azure** no **mesmo** usuário
      (se aparecer um usuário duplicado, faltou o `xms_edov`: apague o duplicado e corrija).
- [ ] Conta da Unità sem cargo no QC vê a tela "Aguardando liberação".
- [x] Provedor **Email** desligado no Supabase (17/12/2026). Para emergência, religar em Sign In / Providers → Email.

## Novos usuários

Não é preciso criar usuário no Supabase:

1. A pessoa entra com a conta Microsoft da Unità e vê "Aguardando liberação".
2. Quem administra define o cargo e as obras dela na tela de usuários e permissões do QC.
3. A tela dela libera sozinha em até 15 segundos.
