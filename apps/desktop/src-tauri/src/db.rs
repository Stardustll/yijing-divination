use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params_from_iter, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value as JsonValue};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DbExecuteResult {
    pub changes: usize,
    pub last_insert_rowid: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlStatement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<JsonValue>,
}

#[derive(Clone)]
pub struct LocalDatabase {
    conn: Arc<Mutex<Connection>>,
}

impl LocalDatabase {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("创建本地数据库目录失败: {e}"))?;
        }
        let conn = Connection::open(path).map_err(|e| format!("打开本地 SQLite 失败: {e}"))?;
        configure_connection(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn =
            Connection::open_in_memory().map_err(|e| format!("创建内存 SQLite 失败: {e}"))?;
        configure_connection(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub fn query(
        &self,
        sql: &str,
        params: &[JsonValue],
    ) -> Result<Vec<Map<String, JsonValue>>, String> {
        let sql_params = convert_params(params)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "数据库互斥锁已损坏".to_string())?;
        let mut stmt = conn
            .prepare(sql)
            .map_err(|e| format!("SQL 预处理失败: {e}"))?;
        let col_names: Vec<String> = stmt
            .column_names()
            .into_iter()
            .map(|name| name.to_string())
            .collect();
        let rows = stmt
            .query_map(params_from_iter(sql_params.iter()), |row| {
                let mut map = Map::with_capacity(col_names.len());
                for (idx, name) in col_names.iter().enumerate() {
                    let val = sql_ref_to_json(row.get_ref(idx)?);
                    map.insert(name.clone(), val);
                }
                Ok(map)
            })
            .map_err(|e| format!("SQL 查询执行失败: {e}"))?;

        let mut results = Vec::new();
        for row in rows {
            results.push(row.map_err(|e| format!("读取查询结果行失败: {e}"))?);
        }
        Ok(results)
    }

    pub fn execute(&self, sql: &str, params: &[JsonValue]) -> Result<DbExecuteResult, String> {
        let sql_params = convert_params(params)?;
        let conn = self
            .conn
            .lock()
            .map_err(|_| "数据库互斥锁已损坏".to_string())?;
        let changes = conn
            .execute(sql, params_from_iter(sql_params.iter()))
            .map_err(|e| format!("SQL 写入执行失败: {e}"))?;
        Ok(DbExecuteResult {
            changes,
            last_insert_rowid: conn.last_insert_rowid(),
        })
    }

    pub fn batch_transaction(
        &self,
        statements: &[SqlStatement],
    ) -> Result<Vec<DbExecuteResult>, String> {
        let mut conn = self
            .conn
            .lock()
            .map_err(|_| "数据库互斥锁已损坏".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启事务失败: {e}"))?;
        let mut results = Vec::with_capacity(statements.len());
        for stmt in statements {
            let sql_params = convert_params(&stmt.params)?;
            let changes = tx
                .execute(&stmt.sql, params_from_iter(sql_params.iter()))
                .map_err(|e| format!("事务语句执行失败: {e}"))?;
            results.push(DbExecuteResult {
                changes,
                last_insert_rowid: tx.last_insert_rowid(),
            });
        }
        tx.commit().map_err(|e| format!("提交事务失败: {e}"))?;
        Ok(results)
    }
}

fn configure_connection(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;",
    )
    .map_err(|e| format!("初始化 SQLite WAL 配置失败: {e}"))
}

fn convert_params(params: &[JsonValue]) -> Result<Vec<SqlValue>, String> {
    let mut out = Vec::with_capacity(params.len());
    for value in params {
        let converted = match value {
            JsonValue::Null => SqlValue::Null,
            JsonValue::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
            JsonValue::Number(n) => {
                if let Some(i) = n.as_i64() {
                    SqlValue::Integer(i)
                } else if let Some(u) = n.as_u64() {
                    SqlValue::Integer(
                        i64::try_from(u).map_err(|_| "整数参数超出 SQLite i64 范围".to_string())?,
                    )
                } else if let Some(f) = n.as_f64() {
                    SqlValue::Real(f)
                } else {
                    return Err("不支持的数值 SQL 参数".to_string());
                }
            }
            JsonValue::String(s) => SqlValue::Text(s.clone()),
            JsonValue::Array(items) => {
                let mut bytes = Vec::with_capacity(items.len());
                for item in items {
                    let b = item
                        .as_u64()
                        .and_then(|v| u8::try_from(v).ok())
                        .ok_or_else(|| "二进制 SQL 参数仅支持 0..255 字节数组".to_string())?;
                    bytes.push(b);
                }
                SqlValue::Blob(bytes)
            }
            JsonValue::Object(_) => {
                return Err("SQL 参数不支持直接传入对象，请先序列化为 JSON 字符串".to_string());
            }
        };
        out.push(converted);
    }
    Ok(out)
}

fn sql_ref_to_json(value: ValueRef<'_>) -> JsonValue {
    match value {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(i) => JsonValue::Number(Number::from(i)),
        ValueRef::Real(f) => Number::from_f64(f)
            .map(JsonValue::Number)
            .unwrap_or(JsonValue::Null),
        ValueRef::Text(bytes) => JsonValue::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => JsonValue::Array(
            bytes
                .iter()
                .map(|b| JsonValue::Number(Number::from(*b)))
                .collect(),
        ),
    }
}

#[tauri::command]
pub async fn db_query(
    state: tauri::State<'_, LocalDatabase>,
    sql: String,
    params: Option<Vec<JsonValue>>,
) -> Result<Vec<Map<String, JsonValue>>, String> {
    let db = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.query(&sql, params.as_deref().unwrap_or(&[])))
        .await
        .map_err(|e| format!("数据库查询线程异常: {e}"))?
}

#[tauri::command]
pub async fn db_execute(
    state: tauri::State<'_, LocalDatabase>,
    sql: String,
    params: Option<Vec<JsonValue>>,
) -> Result<DbExecuteResult, String> {
    let db = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.execute(&sql, params.as_deref().unwrap_or(&[])))
        .await
        .map_err(|e| format!("数据库写入线程异常: {e}"))?
}

#[tauri::command]
pub async fn db_batch_transaction(
    state: tauri::State<'_, LocalDatabase>,
    statements: Vec<SqlStatement>,
) -> Result<Vec<DbExecuteResult>, String> {
    let db = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || db.batch_transaction(&statements))
        .await
        .map_err(|e| format!("数据库事务线程异常: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_db_path(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock")
            .as_nanos();
        std::env::temp_dir().join(format!("yijing-v2-{tag}-{nanos}.db"))
    }

    #[test]
    fn sqlite_wal_mode_crud_and_typed_params() {
        let db_path = unique_temp_db_path("wal-crud");
        let db = LocalDatabase::open(&db_path).expect("open wal sqlite");

        let pragma = db.query("PRAGMA journal_mode", &[]).expect("pragma");
        assert_eq!(
            pragma[0].get("journal_mode").and_then(|v| v.as_str()),
            Some("wal")
        );

        db.execute(
            "CREATE TABLE readings (chart_id TEXT PRIMARY KEY, score INTEGER, note TEXT, raw BLOB)",
            &[],
        )
        .expect("create table");

        let ins = db
            .execute(
                "INSERT INTO readings (chart_id, score, note, raw) VALUES (?, ?, ?, ?)",
                &[json!("YJ-001"), json!(5), json!("乾卦刚健"), json!([1, 2, 255])],
            )
            .expect("insert");
        assert_eq!(ins.changes, 1);

        let rows = db
            .query(
                "SELECT chart_id, score, note, raw FROM readings WHERE chart_id = ?",
                &[json!("YJ-001")],
            )
            .expect("select");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["chart_id"], json!("YJ-001"));
        assert_eq!(rows[0]["score"], json!(5));
        assert_eq!(rows[0]["note"], json!("乾卦刚健"));
        assert_eq!(rows[0]["raw"], json!([1, 2, 255]));

        let upd = db
            .execute(
                "UPDATE readings SET score = ? WHERE chart_id = ?",
                &[json!(4), json!("YJ-001")],
            )
            .expect("update");
        assert_eq!(upd.changes, 1);

        drop(db);
        let _ = fs::remove_file(&db_path);
        let _ = fs::remove_file(format!("{}-wal", db_path.display()));
        let _ = fs::remove_file(format!("{}-shm", db_path.display()));
    }

    #[test]
    fn batch_transaction_commits_and_rolls_back_atomically() {
        let db = LocalDatabase::open_in_memory().expect("open memory sqlite");
        db.execute("CREATE TABLE items (id TEXT PRIMARY KEY, val INTEGER NOT NULL)", &[])
            .expect("create");

        let ok_res = db
            .batch_transaction(&[
                SqlStatement {
                    sql: "INSERT INTO items (id, val) VALUES (?, ?)".to_string(),
                    params: vec![json!("a"), json!(10)],
                },
                SqlStatement {
                    sql: "INSERT INTO items (id, val) VALUES (?, ?)".to_string(),
                    params: vec![json!("b"), json!(20)],
                },
            ])
            .expect("commit batch");
        assert_eq!(ok_res.len(), 2);
        assert_eq!(ok_res[0].changes, 1);
        assert_eq!(ok_res[1].changes, 1);

        // Second statement violates PRIMARY KEY -> first insert must roll back too.
        let err = db.batch_transaction(&[
            SqlStatement {
                sql: "INSERT INTO items (id, val) VALUES (?, ?)".to_string(),
                params: vec![json!("c"), json!(30)],
            },
            SqlStatement {
                sql: "INSERT INTO items (id, val) VALUES (?, ?)".to_string(),
                params: vec![json!("a"), json!(99)],
            },
        ]);
        assert!(err.is_err());

        let rows = db
            .query("SELECT id FROM items ORDER BY id ASC", &[])
            .expect("select after rollback");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["id"], json!("a"));
        assert_eq!(rows[1]["id"], json!("b"));
    }
}
