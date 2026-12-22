-- =============================================================================
-- 044_proposal_any_file.sql
-- Proposta do fornecedor (link de cotação) em qualquer formato: o que não está na lista de tipos do
-- bucket sobe como 'application/octet-stream'. Os anexos da equipe seguem a lista do app.
-- Idempotente. Rodar ANTES de publicar a versão que aceita outros formatos.
-- =============================================================================

update storage.buckets
   set allowed_mime_types = array_append(allowed_mime_types, 'application/octet-stream')
 where id = 'qc-attachments'
   and allowed_mime_types is not null
   and not ('application/octet-stream' = any (allowed_mime_types));
