# Quadro de Concorrência — Unità Engenharia

Aplicação web para montar, equalizar e aprovar **Quadros de Concorrência (QC)**: insumos vindos do orçamento da obra, propostas de fornecedores lado a lado, melhor condição por item, comparação com a verba, revisões (rev00, rev01…) com snapshot congelado, fluxo de aprovação por alçada e trilha de auditoria campo a campo.

Stack: **React 19 + TypeScript (strict) + Vite 7 + Tailwind CSS 4** · **Vercel Functions** · **Supabase (PostgreSQL + Auth + Storage)** · Zod · TanStack Query · React Hook Form. Identidade visual: `identidade visual/DESIGN_SYSTEM.md` (tokens em `src/styles/tokens.css`).

---

## Rodando localmente

```bash
npm install
cp .env.example .env        # DATA_SOURCE=memory já vem configurado
npm run dev                 # http://localhost:5173
```

No **modo demonstração** (`DATA_SOURCE=memory`) a API roda dentro do próprio `vite dev`, com repositórios em memória e o `MockERPProvider`. A semente cria a obra 2041 com um recorte real do orçamento da planilha de QC e três concorrências (rascunho, em aprovação e aprovada + rev01). O seletor **"Demonstração — entrar como"** no topo troca de usuário para testar papéis e aprovações (Suprimentos → Engenharia → Gerente).

> O modo memória é bloqueado em produção na Vercel, a menos que `ALLOW_DEMO_MODE=true`.

### Com Supabase

1. Crie as tabelas. Banco **vazio**: Supabase → SQL Editor → cole `supabase/setup/qc_unita_schema_completo.sql` → Run (gerado por `npm run db:bundle` a partir das migrations; roda numa transação e registra as versões para o CLI). Com o CLI: `supabase db push`.
2. Configure as variáveis (Vercel → Settings → Environment Variables):

| Variável | Onde | Observação |
|---|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | browser | protegidas por RLS |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | server | client do usuário (JWT → RLS) |
| `SUPABASE_SERVICE_ROLE_KEY` | **server apenas** | nunca com prefixo `VITE_`; usada só na sincronização ERP e logs de integração |
| `DATA_SOURCE=supabase` | server | |
| `ERP_PROVIDER` | server | `mock` (padrão) ou `uau`; `senior` ainda não implementado |
| `UAU_BASE_URL`, `UAU_INTEGRATION_TOKEN`, `UAU_LOGIN`, `UAU_PASSWORD` | **server apenas** | obrigatórias com `ERP_PROVIDER=uau`; cole sem aspas |

3. Conceda papéis aos usuários em `user_roles` (novo usuário recebe só o perfil — sem papel, nenhuma obra é visível).
4. Rode a sincronização em **Integração ERP → Sincronizar agora** para trazer obras, fornecedores, insumos e orçamentos.

---

## Fluxo de telas

A barra lateral começa pelo **Início**, a lista de obras: é lá que se escolhe e se troca de obra (não há seletor de obra no topo). A barra lateral tem no topo o botão que a recolhe (recolhida, vira uma faixa estreita com o botão de mostrar) e agrupa as abas em módulos, que abrem e fecham ao clicar no nome (o app lembra quais ficaram fechados): **Concorrências** (Quadro de concorrências, Orçamento, Fora de escopo), **Contratos** (Contratos e aditivos; Estruturas: torres e pavimentos gravados no UAU), **Medições** (medição dos contratos gravados no UAU: quantidade ou % por serviço, enviada como acompanhamento + medição em aberto), **Aprovações** (Minhas aprovações: QCs na vez do usuário e contratos que ele aprovou por último, para enviar ao UAU) **Consulta** (Fornecedores, IPs e Insumos do cadastro da UAU) e **Cadastros e configurações** (De-para, Fluxos de aprovação, Integração ERP). Ao entrar, o app abre o **quadro de concorrências da última obra usada** (ou da única disponível); sem obra escolhida, a seleção de obras.

1. **Orçamento** (`/obras/:id/orcamento`, tela inicial) — a planilha do orçamento (Item → composição → insumos) com o comprometido por QC e o saldo livre; importar orçamento e "Nova concorrência" partem daqui.
2. **Fora de escopo** (`/obras/:id/fora-de-escopo`) — custos que a obra precisa e que **não estão previstos no orçamento**, lançados à parte com motivo e justificativa (ver abaixo).
3. **Concorrências** (`/obras/:id/concorrencias`) — **quadro kanban** por etapa (Em cotação · Em aprovação · Aprovada · Contratada; canceladas sob demanda), uma caixa por QC com orçado × valor e economia. A visão **Por tipo de serviço** continua como alternativa.
4. **Nova concorrência** (`/obras/:id/concorrencias/nova`) — os insumos são escolhidos **na mesma árvore do orçamento**: marca-se o insumo (ou um Item/composição inteiro) e informa-se o **% a consumir**; colunas "% a consumir" e "Verba puxada" ficam fixas à direita. Os IPs do QC saem das linhas marcadas. O "Adicionar linhas do orçamento" dentro do QC usa a mesma tela.
5. **QC** — mapa de cotação, **Vínculos e insumos** (consolidador), dados, escopo, fornecedores, **anexos**, aprovações e histórico.
6. **Solicitação de Contrato** — gerada do QC aprovado (botão "Gerar solicitação de contrato"); abas Solicitação, Itens e vínculos, Aditivos e Anexos. Lista por obra em **Contratos e aditivos**.

### Custos fora de escopo (aba "Fora de escopo")

Itens que não estão previstos no orçamento da obra — não há linha do orçamento para vincular numa concorrência. Cada lançamento tem número sequencial da obra (**FE-001**, FE-002…), insumo (do cadastro ou livre), unidade, quantidade, custo unitário (total = quantidade × unitário, 4 casas), data, **motivo** (solicitação do cliente, omissão do orçamento, alteração de projeto, exigência técnica, exigência legal/concessionária, outros), **justificativa** obrigatória, quem solicitou e, opcionalmente, o Item da EAP do orçamento vigente e o IP.

- A tela mostra o total fora de escopo, o peso sobre o orçamento vigente (destaque acima de 5%), o orçamento + fora de escopo, o resumo por motivo e por Item da EAP e a lista com busca e filtro por motivo.
- Leitura: `budget.read`. Lançar, editar e excluir: permissão nova `out_of_scope.manage` (Administrador, Suprimentos e Engenharia — os papéis que mantêm o orçamento). Tudo na auditoria campo a campo.
- **Ligado ao QC** (migration `027_qc_out_of_scope.sql`, domínio em `shared/domain/competition/scope.ts`):
  - cada lançamento manual aponta o QC a que se refere (`competition_id`, obrigatório na tela quando a obra tem concorrências; o banco recusa QC de outra obra);
  - no mapa do QC cada insumo tem **Quant. FE** (`competition_items.out_of_scope_quantity`; vazio = automático: insumo sem referência do orçamento é 100% FE) e **Unit. FE** (preço contratado);
  - o rodapé do mapa mostra fora de escopo, total e resultado **sem** fora de escopo, além dos totais com ele;
  - as linhas FE dos mapas (revisão corrente de cada QC) aparecem na aba em "Apontados nos QCs", calculadas na leitura e com link para o QC de origem.
- **Desvio** é diferente de fora de escopo: preço ou quantidade acima do orçado num insumo que está no orçamento. É apontado **por linha** no mapa ("desvio de preço" / "desvio de quantidade"), nunca por pacote ou Item da EAP. A quantidade só é comparada quando as referências são só daquele insumo e na mesma unidade.
- Os lançamentos ainda não entram no consumo do orçamento (faixa "comprometido").
- Banco: migration `025_out_of_scope_costs.sql` (tabela `out_of_scope_costs`, numeração por obra, RLS e auditoria). Domínio em `shared/domain/budget/out-of-scope.ts`.

### Fornecedor fora do UAU

Na aba **Fornecedores e condições** do QC, além da busca no cadastro (fornecedores do UAU), dá para convidar quem ainda não está no UAU só com **CNPJ e e-mail** (`POST /revisions/:rid/suppliers/external`). O app cria o fornecedor como cadastro manual (`suppliers.source = manual`, sem `erp_id`, nome = CNPJ formatado) ou reaproveita o CNPJ já cadastrado; o e-mail vai para o link de cotação. O cartão mostra **Fora do UAU** e o botão **Solicitar cadastro**, que abre o app de Cadastro de Fornecedores (`SUPPLIER_SIGNUP_URL`, lido pelo servidor; vazio, o botão não aparece). O contrato só vai ao UAU com o código de pessoa: quando o fornecedor é cadastrado, a sincronização casa pelo CNPJ e preenche o `erp_id`.

### Anexos

Aba **Anexos** no QC (propostas, com o fornecedor; memoriais; documentos) e na solicitação de contrato (contrato, aditivos). O arquivo vai **direto do navegador para o Storage** por URL assinada (`POST /api/attachments/upload-url` → `PUT` → `POST /api/attachments`), sem passar pela Vercel Function (limite de 4,5 MB); a API confere que o objeto chegou antes de gravar os metadados. Até 50 MB; PDF, imagem, Excel, Word, ZIP, CSV. Download por link de 1 minuto. Quem enviou remove o próprio anexo (exceto de revisão congelada); administrador remove qualquer um. Migration `014_attachments.sql`. No modo demonstração o binário fica em memória (`/api/dev-storage/:token`).

### Solicitação de Contrato e Aditivos (abas "Solic. Contrato" / "Solic. Aditivo")

- **Origem**: revisão aprovada do QC, empresa vencedora, tipo de contrato e datas do serviço. Entram os itens com quantidade que a vencedora cotou, ao preço dela; itens que ela não cotou ficam de fora e são anotados nas observações. Vínculos IP · Qtd · Valor vêm dos vínculos de planejamento (valor = quantidade × R$ unitário). Distribuição §1.6 ponderada pelo valor contratado.
- **Cotação escolhida**: se a revisão aprovada tem empresa escolhida por insumo no mapa, nasce uma solicitação por empresa, só com os insumos dela; a verba de cada uma é a dos seus insumos. Para enviar à aprovação, todo insumo com quantidade precisa de empresa (que cotou) com CND válida; a vencedora única fica opcional e a alçada usa o total escolhido.
- **Seções do formulário**: dados iniciais, contratado e 2º contratado, tipo, distribuição, validade, §3 projetos (folha/arquivo/revisão), §4 escopo técnico, §5 materiais com faturamento direto (obrigatório em CTD04/CTD10), §6 critérios de medição (obrigatório), observações e 1.8 adiantamento (valor, data e CAP; vira pedido de compra de adiantamento no "Enviar ao UAU"). No rascunho é possível ajustar especificação e % de retenção por item.
- **Ciclo**: rascunho → **concluído** ao enviar (a aprovação já aconteceu no QC; o QC passa a "Contratada"; dados e itens travados também por trigger). Não há assinatura nem envio ao ERP (sem API de contrato); `sent_to_erp` e `signed` ficam só para contratos antigos e também contam como concluídos. Cancelável no rascunho e concluído; ao cancelar, o QC volta ao status da revisão corrente. Uma solicitação ativa por concorrência e empresa (`contract_requests_one_active_supplier`); o número SC é o maior da obra + 1, com nova tentativa se dois pedidos colidirem. Novas revisões de um QC contratado não desfazem o contrato.
- **Aditivos e distratos**: lançamentos item a item (o valor é sempre a soma dos itens, nunca um valor geral do contrato), numerados por tipo (1º aditivo, 1º distrato…), com motivo, data e nova data de término. Quem digita informa quantidades positivas; o tipo define o sinal: **aditivo** soma (itens do contrato ou itens novos, R$ unitário pode mudar) e **distrato** subtrai (só itens do contrato, ao preço contratado, sem passar da quantidade vigente). No aditivo cada item do contrato também pode **reduzir** (`reduce: true`, ao preço contratado, com as regras do distrato): é o **remanejamento**, zerar uma linha e acrescentar em outra na mesma solicitação. O total do aditivo é o líquido (acréscimos − reduções); a transferência de saldo entre linhas é digitada pelo usuário. Migration `026_addendum_reduce_lines.sql` (regra de sinal do trigger).
- **Vínculos de planejamento por item**: cada item lançado é distribuído entre os IPs (sugestão proporcional ao IP vigente, editável); a soma fecha com a quantidade do item e, no distrato, nenhum IP fica negativo. É o que o planejamento usa para vincular no ERP.
- Fluxo rascunho → aguardando aprovação → **aprovado/reprovado pela Gerência/Diretoria** (papéis `manager`/`director`/`admin` com `approval.decide`; reprovação exige comentário). Um lançamento aberto por vez.
- **Consumo**: lançamentos aprovados entram no **Contratado** da obra (`qc_work_addenda_totals`; distratos reduzem); a vigência passa a ser a nova data do último lançamento aprovado.
- Migrations `013_contract_requests.sql` e `016_addendum_kind_allocations.sql`; domínio em `shared/domain/contract/contract-request.ts` e `shared/domain/contract/addendum.ts`.

### Fluxos de aprovação (tela "Aprovações")

- **Pedido do QC**: na criação (e na aba Dados, enquanto em rascunho) o solicitante informa **material ou mão de obra**, a **origem** (obra ou Suprimentos) e o **diretor aprovador** (RT, SR…; `approval_directors`, não presos às obras). Os três escolhem o fluxo.
- **Fluxos** (`approval_flows` + `approval_flow_steps`, migration `028_approval_flows.sql`, domínio em `shared/domain/approval/flows.ts`), por tipo de solicitação:
  - **contratação**: envio do QC;
  - **desvio de custo ou quantidade**: entra sozinho no fim do plano quando alguma linha do mapa tem desvio;
  - **aditivo/distrato** e **aditivo de prazo** (sem itens, com nova data): vêm da tela de Contratos e usam os critérios do QC de origem.
- **Escolha do fluxo**: critério vazio vale para qualquer pedido; vence o fluxo mais específico. Cada etapa tem papel, alçada mínima e pode ser a **etapa do diretor do pedido**. Diretor com usuário ligado: só ele decide; sem usuário, qualquer pessoa com o papel.
- **Sem fluxo**: sem fluxo de contratação valem as etapas gerais (`approval_steps`); sem fluxo de aditivo vale a decisão única da Gerência/Diretoria (como antes).
- **Aditivos em etapas** (`addendum_approvals`): o aditivo só fica aprovado na última etapa.
- **Configuração**: todos consultam a tela **Aprovações**; só o administrador cadastra fluxos e diretores. A migration cria fluxos iniciais iguais às etapas atuais (mais "Contratação de serviço (RT/SR)" com o diretor no fim, o de desvio com o diretor do pedido e os de aditivo/prazo com a Gerência). Os aprovadores definitivos são cadastrados na tela.

### Consumo do orçamento

- **Contratado**: revisão efetiva aprovada (última aprovada; uma rev01 em rascunho não substitui a rev00 aprovada até ser aprovada).
- **Em aprovação**: revisão enviada. **Em cotação**: estimativa do rascunho (vencedora indicada, ou melhor condição por item).
- O valor de cada QC é distribuído pelos tipos de serviço conforme os vínculos dos itens; QCs criados por insumos aparecem no tipo de serviço de maior valor.

### Orçamento da obra — importação via Excel

Na obra, **Importar orçamento (Excel)** lê a planilha no navegador — formato padrão: **orçamento analítico** (`NÍVEL · ITEM_PLA · ITEM · SERVIÇO · DESCRIÇÕES · UNID. · QNT · CUSTO UNITÁRIO · CUSTO TOTAL`; SERVIÇO = "Item" é grupo, ITEM preenchido é composição, ITEM vazio é insumo da composição ITEM_PLA; "CUSTO RASO" do topo é usado para conferência; Vínculo PL opcional). O modelo antigo da planilha de QC (aba "Orçamento", com Vínculo PL) continua aceito. Cabeçalho localizado automaticamente e mostra uma prévia (total, linhas, composições, IPs e avisos) antes de gravar. O parser é puro (`shared/domain/budget/excel-import.ts`) e o servidor revalida tudo (Zod + consistência). Cada importação cria uma **nova versão vigente**; versões anteriores e QCs existentes ficam intactos.

- Linha do orçamento = insumo de uma composição com seu Vínculo PL; chave estável `EAP|código|IP[|n]` permite reimportar sem perder vínculos.
- O **Custo Total** da planilha é a referência (o unitário é derivado), igual ao orçamento oficial.
- A aba **Orçamento** da obra mostra a estrutura da planilha (Item → composição → insumos, níveis recolhíveis como no Excel, subtotais por Item) com cada linha com os QCs que a usam (com o % de cada um) e o % / R$ ainda livre.
- Testado com a planilha de exemplo: 3.327 linhas, 903 composições, 176 IPs, R$ 51.752.715,62.

### Nova obra pela UAU + orçamento do SharePoint

**Nova obra** escolhe Empresa → Obra → Orçamento a partir da aba **Orçamento** do Excel **BD_Orçamentos** no SharePoint (pasta `06 - API` do site controle-ti) (lida pelo Microsoft Graph, `server/infrastructure/budget-sheet`): `Empresa_pla` e `Obra_pla` são os códigos da empresa e da obra na UAU, e `NumOrca_pla` o nº do orçamento. A chave da obra é sempre empresa + obra (o mesmo código de obra pode existir em mais de uma empresa da UAU). A UAU (`Empresa/ObterEmpresasAtivas`, `Obras/ObterObrasAtivas`) só completa os nomes; se ela não responder, as listas aparecem pelos códigos.

- O orçamento é lido e conferido **antes** de criar a obra; entra como versão vigente (origem `sharepoint`), ordenado pelos códigos, com as **composições auxiliares abertas** (cada insumo da auxiliar é uma linha e guarda de qual auxiliar veio). Se a gravação falhar depois de criada a obra, o erro avisa e indica "Atualizar orçamento".
- **Atualizar orçamento** (`POST /works/:id/budget-sheet/refresh`) reimporta o mesmo nº (ou outro) como nova versão; QCs e versões anteriores ficam intactos.
- A aba é grande: um índice só com as colunas de chave/total é lido em blocos e fica 5 min em memória; o orçamento escolhido lê só as linhas dele. Sem credenciais do Graph, o modo demonstração usa orçamentos de exemplo (obras 2041, 2055, 1980 e a nova 2070).
- Rotas: `GET /work-setup/options` (empresas → obras → orçamentos), `POST /works/from-uau`, `POST /works/:id/budget-sheet/refresh`. Variáveis em `.env.example` (`MS_GRAPH_*`, `BUDGET_SHEET_*`); migration `017_budget_sheet.sql`.

### Excluir obra e simulado (administrador global)

- **Excluir obra** (`DELETE /api/works/:id`, corpo `{ confirmCode }` = número da obra): apaga a obra de vez com orçamentos, concorrências, contratos, aditivos e anexos (e os arquivos no Storage). No Supabase é a função `qc_purge_work` (migration `024_purge_work.sql`), só para a service_role: suspende as travas de revisão/contrato e a auditoria linha a linha dentro da própria transação e deixa um registro único da exclusão em `audit_logs`.
- **Simulado** (`/api/works/:id/simulation`): `reset` apaga concorrências e contratos da obra (`qc_purge_work` mantendo a obra) e `run` gera um cenário por chamada (cabe no tempo da função): cotação, aprovação parada em cada alçada ativa, reprovada, aprovada, cotação escolhida, contrato concluído/cancelado, aditivo aguardando/aprovado, distrato e nova revisão. Usa os mesmos casos de uso das telas; como o administrador decide todas as alçadas, a rota usa os repositórios sem RLS (`session.elevated`) depois de conferir o administrador.

### Vínculos de planejamento (aba "Vínculos e insumos")

**Um QC pode reunir vários IPs.** Na criação escolhem-se os IPs e depois as linhas do orçamento, uma a uma (pré-selecionadas as que têm saldo). No QC, **Adicionar linhas do orçamento** inclui linhas de qualquer IP; cada linha vinculada pode ser ajustada ou desvinculada; itens podem ser removidos.

**% da linha a comprometer (verba puxada).** Para cada linha escolhida o usuário informa o percentual que a contratação compromete (padrão: o % ainda livre; há "Aplicar às selecionadas" para lançar o mesmo % em lote). Esse percentual define:

- **Verba puxada** = Custo Total da linha × % (100% = custo total exato, sem arredondamento);
- **Quantidade vinculada** = quantidade da linha × %.

Gravados em `competition_item_links.budget_share` (`ratio6`) e `budget_value` (`money4`) — migration `012_link_share.sql`. A soma dos % de uma linha entre os QCs da obra (revisão efetiva de cada um) não pode passar de 100%: o servidor recusa com `SHARE_OVER_BALANCE`, e a tela mostra o máximo livre. Na aba Vínculos, cada linha tem os campos **% da linha** e **Qtd. vinculada** (editar um recalcula o outro); o orçado do item/QC passa a ser a soma das verbas puxadas, e a quantidade do item acompanha a soma vinculada quando estava fechada com ela.


Cada item do QC é amarrado a um ou mais pares **insumo do orçamento × vínculo de planejamento** com quantidade (`competition_item_links`). Na criação a amarração vem do orçamento; o usuário pode trocar o insumo, o vínculo (filtrado pelos vínculos onde aquele insumo existe), dividir quantidades, incluir/remover vínculos e "Ajustar proporcional". O orçado do item e do QC passa a ser o orçamento dos vínculos selecionados. A soma vinculada deve fechar com a quantidade do item para enviar à aprovação. O consolidador mostra, por vínculo e por insumo: orçado × outros QCs da obra × este QC × saldo (destaca o que ficaria acima do orçado).

---

## Arquitetura

```
UI (React)  →  /api/* (Vercel Function única)  →  Casos de uso  →  Domínio puro  
                     server/http/router.ts         server/application   shared/domain
                                                        │
                                                        ▼
                                              Portas (ports.ts)
                                       ┌────────────┴────────────┐
                              Repositórios Supabase       Repositórios em memória
                              (RLS + triggers)            (dev/demo/testes)
                                       │
                               PostgreSQL (Supabase)
                                                        ERPProvider (Mock | UAU | Senior) — só no servidor
```

```
api/router.ts                    Vercel Function (rewrite /api/* → /api/router)
server/
  http/router.ts                 controllers finos + validação Zod + erros padronizados + correlationId
  application/
    context.ts                   Actor, permissões, AppError
    ports.ts                     interfaces dos repositórios
    use-cases/                   competitions · contracts · catalog · works · erp-sync
  infrastructure/
    supabase/                    clients (user/service) + repositórios
    memory/                      banco em memória com as mesmas garantias + semente
    erp/                         ERPProvider, MockERPProvider, stubs UAU/Senior
shared/
  domain/                        Decimal (BigInt), melhor condição, orçamento, revisões, aprovação, snapshot, distribuição
  contracts/                     DTOs + schemas Zod usados por UI e API
  format.ts                      formatação pt-BR (sem float)
src/
  styles/tokens.css              única fonte de cores/tipos/raios/sombras
  components/ui, components/layout
  features/competitions          lista, mapa do QC, dados, escopo, fornecedores, aprovações, histórico
  features/contracts             solicitação de contrato, itens e vínculos, aditivos
  features/catalog, integration, auth
supabase/
  migrations/001…025             schema versionado (nada manual no painel)
  tests/                         smoke de RLS/auditoria/congelamento + usuários do teste de integração
```

**O domínio é compartilhado**: `buildQcMap()` roda na API (para persistir melhores condições e validar o envio) e no browser (recalcula o mapa instantaneamente enquanto o preço é digitado, com atualização otimista). A regra é uma só.

### Valores monetários

- Banco: `numeric(18,4)` (domínios `money4`, `qty4`; percentuais `ratio6` 0..1).
- Leitura via PostgREST com cast `::text` — o JSON nunca passa por `float`.
- Domínio: classe `Decimal` sobre `BigInt`, arredondamento half-up. Entrada do usuário aceita `1.234,56`, `1234,56`, `R$ 150.000`.

---

## Do Excel para o modelo relacional

| Planilha (`QC rev00`, `Orçamento`, `Insumos`, `Listas`, `Solic. Contrato/Aditivo`) | Modelo |
|---|---|
| Orçamento: Item (EAP) → Composição (CPU/CPO) → Insumo (IM/IS/IP) + **Vínculo PL** | `budgets` → `budget_items` (EAP) → `activities` → `activity_items` (`package_code`) · `materials` |
| QC: insumos do pacote, QUANT. somada, R$ UNIT. médio | `competition_items` (cópia congelável: orçado + quantidade equalizada, % mat/equip/ret, escopo) |
| Colunas de fornecedores (Razão, Fantasia, Contato, CNPJ, Validade CND) | `suppliers` + `competition_suppliers` (snapshot dos dados na revisão + condições comerciais) |
| R$ UNIT./R$ TOTAL/OBS por fornecedor | `supplier_proposals` + `supplier_proposal_items` |
| Melhores Condições (MINIFS ≠ 0) | `best_conditions` (calculado no domínio; override manual com justificativa) |
| Total orçado, Verba já utilizada, Acréscimos/Reduções, Verba disponível, Resultado QC/Orçamento | `competition_revisions.budget_*` + `compareWithBudget()` |
| R$ Total Equalizado rev00/rev01/rev02 | `competition_revisions` (uma linha por revisão, cópia integral via `qc_clone_revision`) |
| Prazo, Pagamento, Reajuste, Pontos +/−, Empresa vencedora, Justificativa, Tipo de contrato | `competition_suppliers.*_terms`, `competition_revisions.winner_*`, `contract_types` (aba Listas) |
| "Faltam campos a serem preenchidos" | `validateForSubmission()` |
| Aprovações (Gerente/Coordenador…) | `approval_steps` (alçadas) + `approvals` |
| Solic. Contrato §1.6 Distribuição | `computeDistribution()` · `contract_requests`/`contract_request_items` |
| Vínculos por bloco/pavimento | `contract_item_allocations` |
| Análise IPs (Custo Orçado × Seleção QC por IP) / colunas "Vínculos" | `competition_item_links` + `consolidate()` + `qc_work_link_commitments` |
| Solic. Aditivo | `contract_addenda` + `contract_addendum_items` |

---

## Regras de negócio implementadas

- **Melhor condição**: menor R$ unitário > 0 entre fornecedores participantes; empate → coluna mais à esquerda; total = unitário × quantidade equalizada (4 casas).
- **Ranking**: só propostas completas (todos os itens com quantidade). Resultado = verba disponível − total; % sobre o total orçado.
- **Revisões**: só rascunho é editável; uma revisão aberta por vez; nova revisão copia o rascunho corrente (que passa a "Substituída", só leitura, para comparar as negociações) ou a última aprovada/reprovada. Em aprovação, não se cria revisão.
- **Aprovação**: sequencial; quem decide precisa do papel da etapa (global ou na obra); reprovação exige comentário; Diretoria só acima de R$ 500 mil (configurável em `approval_steps`).
- **Congelamento**: aprovada ⇒ snapshot JSON canônico + SHA-256; triggers `guard_frozen_revision*` bloqueiam qualquer UPDATE/DELETE na revisão e nos filhos, inclusive vindos do ERP ou do service role. Única transição permitida: `approved → superseded`.
- **Validação de envio**: datas, responsáveis, tipo de contrato, vencedora + justificativa, ≥ 3 fornecedores participantes, todos os itens cotados, CND da vencedora vigente.

## Segurança

- **RLS em todas as tabelas** (`006_rls.sql`), baseada em `auth.uid()` + `user_roles` (papel global ou por obra) + `role_permissions`.
- A API usa o **JWT do usuário** em todas as operações de negócio — o banco reaplica as permissões mesmo que a API falhe.
- `service_role` só na sincronização ERP e em `integration_logs`.
- Storage: bucket privado `qc-attachments`, caminho `{work_id}/{entidade}/{id}/arquivo`, políticas por obra (`007_storage.sql`); a tabela `attachments` guarda só metadados.

## Auditoria

Trigger `audit_row_changes()` em todas as tabelas críticas grava **uma linha por campo alterado**: `user_id`, `entity`, `entity_id`, `field`, `old_value`, `new_value`, `revision_id`, `work_id`, `origin` e `correlation_id`. A API envia `x-audit-origin` e `x-correlation-id` (headers do PostgREST); com service role, `x-actor-id` identifica o usuário real. `audit_logs` é append-only.

## Integração ERP

`ERPProvider` (`getWorks`, `getWork`, `getBudget`, `getSuppliers`, `getMaterials`, `pushContract`, e as listas `listCompanies`/`listWorkOptions` do seletor de nova obra). Hoje: `MockERPProvider` e `UauERPProvider` (só leitura; empresas e obras ativas para a nova obra e, na sincronização, apenas **fornecedores** = pessoas jurídicas ativas do cadastro de pessoas da UAU, deduplicadas por CNPJ; pessoas físicas ficam de fora). O que o provider ainda não implementa aparece como "ignorado" na sincronização "Tudo". `senior` lança `ErpNotConfiguredError`. Cada operação gera `integration_logs` (data/hora, provider, operação, ID, status, contagens, mensagem/erro, `correlationId`). A sincronização reconstrói as linhas do orçamento — QCs guardam cópia própria e revisões aprovadas estão congeladas.

---

## Testes

```bash
npm run check              # typecheck (app + server) + regra "nenhum hex fora de tokens.css" + testes
npm test                   # domínio (Decimal, melhor condição, revisões, aprovação) + API em memória
npm run test:integration   # repositórios Supabase contra PostgREST real (ver supabase/tests)
```

O teste de integração foi executado contra Postgres 16 + PostgREST 12 com as migrations deste repositório (RLS, triggers de auditoria e congelamento ativos).

## Próximos passos sugeridos

1. ~~Telas de **Solicitação de Contrato** e **Aditivos**~~ — feito (migration 013).
2. ~~Upload de anexos (propostas/memoriais)~~ — feito (migration 014).
3. Implementar `UauERPProvider`/`SeniorERPProvider` e agendar a sincronização (Vercel Cron).
4. Gerar tipos do banco (`supabase gen types typescript`) e tipar os repositórios.
5. Exportação do mapa em PDF/Excel no layout atual da planilha.
