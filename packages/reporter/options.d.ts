export interface QoreOptions {
  /** Address of QORE. Default: QORE_URL */
  url?: string;
  /** An API token with the Tester role. Default: QORE_TOKEN. Keep it out of your code. */
  token?: string;
  /** The project's key. Default: QORE_PROJECT */
  project?: string;
  /** A name for the new run. Default: QORE_RUN_NAME */
  run?: string;
  /** Add to this open run instead of starting one. Default: QORE_RUN */
  runNumber?: string | number;
  /** Default: QORE_ENVIRONMENT */
  environment?: string;
  /** Create a case for each test that matches none. Default: QORE_CREATE_MISSING, or false */
  createMissing?: boolean;
  /** Finish the run at the end. Default: QORE_FINISH, or true for a run this reporter started */
  finish?: boolean;
}
