export type SqlParam = string | number | null;

export type Statement = {
  sql: string;
  params?: SqlParam[];
};

/** The portable database port. Multi-statement writes use batch(), never BEGIN. */
export interface Database {
  all<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  get<T>(sql: string, params?: SqlParam[]): Promise<T | undefined>;
  run(sql: string, params?: SqlParam[]): Promise<{ lastId: number; changes: number }>;
  batch(statements: Statement[]): Promise<void>;
  exec(sql: string): Promise<void>;
}
