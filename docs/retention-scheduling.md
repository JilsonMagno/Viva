# Agendamento da retenção de relatórios

A retenção padrão é de 90 dias, mas **não está automatizada** no repositório. A função existe na migration `20261122210000_harden_reports.sql`:

```sql
select public.viva_prune_reports();
```

Ela exige `service_role` e recusa prazos menores que 1 dia.

## Opções avaliadas

| Opção | Situação |
| --- | --- |
| Supabase Cron / `pg_cron` | Preferida se a extensão estiver disponível no projeto. Requer validação no painel e permissão para criar a extensão e o job. |
| Vercel Cron | Exigiria um endpoint autenticado que chame a RPC com `service_role`; aumenta a superfície de ataque e não foi implementado. |
| Agendador externo | Possível, mas exige guardar uma credencial de servidor fora do repositório e um endpoint dedicado. |

## Procedimento seguro (pg_cron)

1. Confirmar no projeto Supabase autorizado que `pg_cron` está disponível e habilitado.
2. Confirmar que o job pode executar a função como `service_role` ou como owner com privilégio de `DELETE` em `viva_reports`.
3. Criar o job em horário de baixa carga:

```sql
select cron.schedule(
  'viva-prune-reports',
  '15 3 * * *',
  $$select public.viva_prune_reports(interval '90 days');$$
);
```

4. Validar com um relatório de teste antigo em staging, nunca com dados reais de saúde.
5. Conferir `cron.job` e `cron.job_run_details` depois da primeira execução.
6. Só então considerar a retenção automatizada.

## Limitações

- O repositório não contém um job agendado nem confirma a disponibilidade de `pg_cron`.
- Nenhuma migration de cron foi criada para evitar falha em ambientes sem a extensão.
- A limpeza manual continua disponível no SQL Editor para o owner do projeto.
