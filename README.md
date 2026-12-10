<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/17e4d5da-6ec3-4a02-a582-18882db82354

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## Renomear clientes

Antes de implantar esta versão, execute `sql/rename-client.sql` no SQL Editor
do projeto Supabase usado pelo aplicativo. O script pode ser executado novamente.
O servidor precisa de `SUPABASE_SERVICE_ROLE_KEY`, como nas demais operações
administrativas existentes.

Em Configurações → Clientes, clique no lápis ao lado do nome e use Salvar.
A alteração preserva os vínculos dos chamados e usuários da empresa, logos,
responsáveis e configurações de WhatsApp e SLA. Nomes vazios, `Todos` e nomes
duplicados são rejeitados. Backups anteriores preservam os dados da época.

Após implantar, valide criar e editar um chamado sem recarregar a página e
renomear um cliente com chamados existentes. Confirme os filtros, usuários
vinculados e notificações. Teste também com um usuário de outra empresa.
