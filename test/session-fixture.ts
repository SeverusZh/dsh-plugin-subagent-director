/**
 * rc.1 test Session construction.
 *
 * The concrete Session class and the plugin-record helpers live in
 * @deepseek-ai/dsh-session-store; @deepseek-ai/dsh-session keeps the Session
 * type and header/log validation. ArraySessionData binds a SessionDataService,
 * which this fixture owns for the test process.
 */
import { Context } from '@deepseek-ai/cordis';
import { buildSessionHeader, checkSessionLog, SessionId } from '@deepseek-ai/dsh-session';
import type { Session, SessionHeaderMeta } from '@deepseek-ai/dsh-session';
import { ArraySessionData, SessionDataService } from '@deepseek-ai/dsh-session-data';
import { Session as StoreSession } from '@deepseek-ai/dsh-session-store';

class TestSessionDataService extends SessionDataService {}

const dataContext = new Context();
const sessionData = new TestSessionDataService(dataContext);

export function createTestSession(id: string, meta: SessionHeaderMeta = {}): Session {
  const header = buildSessionHeader(SessionId(id), { createdAt: 1, ...meta });
  const log = checkSessionLog(header.id, header, undefined, undefined, 'snapshot');
  return StoreSession.fromData(new ArraySessionData(log, sessionData), { mode: 'create' });
}
