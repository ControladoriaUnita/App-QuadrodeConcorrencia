# Login com a conta Microsoft — configuração do QC

Desde a v25 o QC só aceita entrar com a conta Microsoft 365 da Unità (Kit - Login Microsoft, **trilha B**:
provedor Azure do próprio Supabase). Não existe mais e-mail e senha.

> **Atenção:** sem os passos 1 a 3 abaixo, **ninguém consegue entrar** depois que a v25 for publicada.
> Faça a configuração e o teste com 2 pessoas **antes** de liberar a versão.

## 1. Registro no Entra — "Quadro de Concorrência"

Seguir `Kit - Login Microsoft/1-registrar-no-entra.md`:

- [ ] Novo registro **Quadro de Concorrência**, locatário único (só contas da Unità).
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
| Azure Tenant URL | `https://login.microsoftonline.com/<ID do locatário da Unità>/v2.0` |

- [ ] **Allow new users to sign up = desligado** (só entra quem já foi cadastrado no QC).
- [ ] **URL Configuration** → Site URL `https://quadro-de-concorrencia.vercel.app`; Redirect URLs: o mesmo endereço e `http://localhost:5173`.

## 3. Testes antes de avisar a equipe

- [ ] Pessoa cadastrada entra com a Microsoft e vê as mesmas obras e telas de antes.
- [ ] Em Authentication → Users ela aparece com as identidades **email + azure** no **mesmo** usuário
      (se aparecer um usuário duplicado, faltou o `xms_edov`: apague o duplicado e corrija).
- [ ] Conta da Unità sem cadastro no QC vê "Seu usuário ainda não tem acesso ao Quadro de Concorrência".
- [ ] Depois que todos entrarem: desligar o provedor **Email** no Supabase.

## Novos usuários

Continuam sendo cadastrados como hoje (usuário no Supabase + `qc_conceder_acesso(email, papel, obra)`).
O e-mail cadastrado precisa ser o mesmo da conta Microsoft.
