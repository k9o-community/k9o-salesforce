-- 1.0.7: two tables no code writes and no served route reads are dropped (a table nothing writes is dropped, not declared).
DROP TABLE IF EXISTS salesforce_bulk_update_counter;
DROP TABLE IF EXISTS salesforce_soql_query_hourly;
