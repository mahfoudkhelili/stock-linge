alter table public.user_app_preferences
  add column if not exists dashboard_layout jsonb not null default '{
    "cards": [
      {"id":"products","visible":true,"size":"medium"},
      {"id":"negative","visible":true,"size":"medium"},
      {"id":"requests","visible":true,"size":"medium"},
      {"id":"photos","visible":true,"size":"medium"},
      {"id":"linge-products","visible":false,"size":"medium"},
      {"id":"tapis-products","visible":false,"size":"medium"},
      {"id":"linge-negative","visible":false,"size":"medium"},
      {"id":"tapis-negative","visible":false,"size":"medium"}
    ],
    "order": ["products","negative","requests","photos","linge-products","tapis-products","linge-negative","tapis-negative"]
  }'::jsonb;