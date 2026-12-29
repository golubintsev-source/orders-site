-- Только администратор читает все задачи для сводной статистики.
-- Права на запись и чтение участников остаются в существующих политиках.
DROP POLICY IF EXISTS "order_tasks_statistics_admin_select" ON public.order_tasks;
CREATE POLICY "order_tasks_statistics_admin_select" ON public.order_tasks
  FOR SELECT TO authenticated
  USING ((SELECT public.current_app_role()) = 'admin');

