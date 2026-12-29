export const schema = `
CREATE TABLE store (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  serviceId TEXT NOT NULL, schemaVersion INTEGER NOT NULL, instance TEXT NOT NULL
) STRICT;
CREATE TABLE reviews (
  review TEXT PRIMARY KEY, workspace TEXT NOT NULL, path TEXT NOT NULL, key TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1, head INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1, closed TEXT NOT NULL DEFAULT 'open' CHECK(closed IN ('open','owner','agent')),
  cursor INTEGER NOT NULL DEFAULT 0, readSeq INTEGER NOT NULL DEFAULT 0 CHECK(readSeq<=cursor),
  createdAt INTEGER NOT NULL, UNIQUE(workspace,path)
) STRICT;
CREATE TABLE revisions (
  review TEXT REFERENCES reviews, revision INTEGER, digest TEXT NOT NULL, packet TEXT NOT NULL,
  blobs TEXT NOT NULL, base INTEGER, at INTEGER NOT NULL,
  PRIMARY KEY(review,revision), FOREIGN KEY(review,base) REFERENCES revisions
) STRICT;
CREATE TABLE watched(review TEXT PRIMARY KEY REFERENCES reviews,enabled INTEGER NOT NULL) STRICT;
CREATE TABLE grants (
  review TEXT REFERENCES reviews, grantId TEXT, type TEXT NOT NULL CHECK(type IN ('pair','session')),
  epoch INTEGER NOT NULL, origin TEXT NOT NULL, secretHash TEXT NOT NULL, requestHash TEXT,
  issuedAt INTEGER NOT NULL, expiry INTEGER NOT NULL, consumedAt INTEGER, revokedAt INTEGER,
  PRIMARY KEY(review,grantId), UNIQUE(review,secretHash),
  CHECK((type='session')=(requestHash IS NOT NULL))
) STRICT;
CREATE TABLE leases (
  review TEXT PRIMARY KEY REFERENCES reviews, generation INTEGER NOT NULL, epoch INTEGER NOT NULL,
  instance TEXT NOT NULL, owner TEXT NOT NULL, secretHash TEXT, heartbeat INTEGER, expiry INTEGER,
  CHECK((secretHash IS NULL)=(heartbeat IS NULL) AND (heartbeat IS NULL)=(expiry IS NULL))
) STRICT;
CREATE TABLE events (
  review TEXT, sequence INTEGER, epoch INTEGER NOT NULL, revision INTEGER NOT NULL,
  kind TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(review,sequence), FOREIGN KEY(review,revision) REFERENCES revisions
) STRICT;
CREATE INDEX unread ON events(review,kind,sequence);
CREATE TABLE operations (
  review TEXT REFERENCES reviews, principal TEXT, operationId TEXT, method TEXT NOT NULL,
  requestHash TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(review,principal,operationId)
) STRICT;
CREATE TABLE batches (
  review TEXT, batchId TEXT, epoch INTEGER NOT NULL, revision INTEGER NOT NULL,
  requestHash TEXT NOT NULL, body TEXT NOT NULL, receipt TEXT NOT NULL,
  PRIMARY KEY(review,batchId), FOREIGN KEY(review,revision) REFERENCES revisions
) STRICT;
CREATE TABLE replies (
  review TEXT REFERENCES reviews, replyId TEXT, text TEXT NOT NULL, outcomes TEXT NOT NULL,
  leaseGeneration INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(review,replyId)
) STRICT;
CREATE TABLE items (
  review TEXT, id TEXT, batchId TEXT NOT NULL, ordinal INTEGER NOT NULL, delivery INTEGER NOT NULL,
  kind TEXT NOT NULL, question TEXT, payload TEXT NOT NULL, follows TEXT,
  version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'received'
    CHECK(status IN ('received','acknowledged','clarify','deferred','applied','answered')),
  ackAt INTEGER, replyId TEXT, reason TEXT,
  CHECK(status NOT IN ('clarify','deferred') OR reason IS NOT NULL),
  PRIMARY KEY(review,id), UNIQUE(review,batchId,ordinal), UNIQUE(review,delivery),
  FOREIGN KEY(review,batchId) REFERENCES batches, FOREIGN KEY(review,follows) REFERENCES items,
  FOREIGN KEY(review,replyId) REFERENCES replies
) STRICT;
CREATE INDEX outstanding ON items(review,delivery) WHERE status NOT IN ('answered','applied');
CREATE TABLE questions (
  review TEXT, revision INTEGER, id TEXT, semanticHash TEXT NOT NULL, version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open','answered','reopened','approved')),
  answerItem TEXT, carriedFrom INTEGER, PRIMARY KEY(review,revision,id),
  CHECK((state='answered')=(answerItem IS NOT NULL)),
  FOREIGN KEY(review,revision) REFERENCES revisions, FOREIGN KEY(review,answerItem) REFERENCES items,
  FOREIGN KEY(review,carriedFrom,id) REFERENCES questions
) STRICT;
CREATE TABLE approvals (
  review TEXT, revision INTEGER, scope TEXT, question TEXT NOT NULL, digest TEXT NOT NULL,
  scopeHash TEXT NOT NULL, bindings TEXT NOT NULL, grantId TEXT NOT NULL, sequence INTEGER NOT NULL,
  at INTEGER NOT NULL, PRIMARY KEY(review,revision,scope),
  FOREIGN KEY(review,revision,question) REFERENCES questions, FOREIGN KEY(review,grantId) REFERENCES grants
) STRICT;
PRAGMA user_version=1;
`;
