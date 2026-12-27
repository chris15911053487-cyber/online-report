/* 工作台菜单「单品毛利分析」（内置页面，前端 views/ItemMarginView.tsx）。
   只在没有这条菜单时新增：名称、排序、可见角色以后在「菜单与角色」里改，重启不会覆盖；不想用就停用（删除后重启会再加回来）。 */
IF OBJECT_ID(N'dbo.nav_menu_items', N'U') IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM dbo.nav_menu_items WHERE route_key = N'item-margin')
  INSERT INTO dbo.nav_menu_items (label, route_key, sort_order, enabled, roles_json, menu_kind, created_at, updated_at)
  VALUES (N'单品毛利分析', N'item-margin', 60, 1, N'["admin","leader"]', N'builtin', DATEADD(HOUR, 8, SYSUTCDATETIME()), DATEADD(HOUR, 8, SYSUTCDATETIME()));
