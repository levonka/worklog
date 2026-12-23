import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import type { Agent, AgentModelView, AgentRequest, AgentRun, Agreement, AppBundleState, BotSettings, BotView, BranchPlace, BranchesState, BuildCell, Call, CallTopic, ChatDirects, ChecklistStage, Colleague, Direction, FocusAction, FocusData, IntegrationSetting, IntegrationsView, JiraHealth, Link, LinkKind, MigrationView, Note, NoteFile, NoteUrl, Onboarding, OnboardingPatch, Profile, ProfileUpload, QuickLink, QuickLinkGroup, RepeatDay, SecretKind, Status, Terminal, Ticket, Todo, UpdateCheckResult, UpdateRun, UpdateStatus, WorkEvent, WorklogState } from '@worklog/model';
import type { Observable } from 'rxjs';

export interface NewDirection {
  title: string;
  tickets?: string[];
  status?: Status;
  waitingFor?: string;
}

export interface DirectionPatch {
  title?: string;
  waitingFor?: string | null;
  /** null: back to the search in origin and the template */
  branch?: string | null;
}

export interface StatusChange {
  status: Status;
  index?: number;
  waitingFor?: string | null;
}

export interface NewLink {
  url: string;
  title?: string;
  kind?: LinkKind;
  description?: string;
}

export interface NoteBody {
  title?: string;
  body?: string;
  directionIds?: string[];
  files?: NoteFile[];
  urls?: NoteUrl[];
  /** null makes a checklist a plain note again */
  beforeStage?: ChecklistStage | null;
  /** the user confirmed the note is still true */
  verified?: true;
}

export interface NewTodo {
  text: string;
  directionId?: string;
  requestedBy?: string;
  due?: string;
  onDay?: true;
  time?: string;
  url?: string;
}

export interface TodoPatch {
  text?: string;
  directionId?: string | null;
  requestedBy?: string | null;
  due?: string | null;
  onDay?: boolean;
  time?: string | null;
  url?: string | null;
  note?: string | null;
  done?: boolean;
  background?: boolean;
}

export interface NewColleague {
  name: string;
  position?: string;
  team?: string;
  areas?: string[];
  contact?: string;
  birthday?: string;
  note?: string;
}

export interface ColleagueChange {
  name?: string;
  position?: string | null;
  team?: string | null;
  areas?: string[];
  contact?: string | null;
  birthday?: string | null;
  chat?: string | null;
  note?: string | null;
  archived?: boolean;
}

export interface NewAgreement {
  text: string;
  participantIds: string[];
  date?: string;
  directionId?: string;
  url?: string;
}

export interface NewQuickLink {
  groupTitle: string;
  title: string;
  url: string;
}

/** applied is false when there was nothing to undo or redo */
export interface HistoryAnswer {
  applied: boolean;
}

function directionUrl(id: string): string {
  return `/api/directions/${encodeURIComponent(id)}`;
}

function todoUrl(id: string): string {
  return `/api/todos/${encodeURIComponent(id)}`;
}

export interface CallChange {
  title?: string | null;
  attended?: boolean;
  summary?: string;
  forMe?: string[];
  topics?: CallTopic[];
  promises?: { colleagueId?: string; guest?: string; text: string }[];
  outcomes?: string[];
  open?: string[];
  next?: string[];
}

@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly http = inject(HttpClient);

  getState(): Observable<WorklogState> {
    return this.http.get<WorklogState>('/api/state');
  }

  getChatApp(): Observable<{ origin: string | null; app: boolean }> {
    return this.http.get<{ origin: string | null; app: boolean }>('/api/chat-app');
  }

  openInChatApp(url: string): Observable<void> {
    return this.http.post<void>('/api/chat-app/open', { url });
  }

  getAppBundle(): Observable<{ state: AppBundleState }> {
    return this.http.get<{ state: AppBundleState }>('/api/app');
  }

  openAppBundle(): Observable<void> {
    return this.http.post<void>('/api/app/open', {});
  }

  getMigration(): Observable<MigrationView> {
    return this.http.get<MigrationView>('/api/migration');
  }

  dismissMigration(): Observable<void> {
    return this.http.post<void>('/api/migration/dismiss', {});
  }

  getProfile(): Observable<{ profile: Profile | null }> {
    return this.http.get<{ profile: Profile | null }>('/api/profile');
  }

  createDirection(body: NewDirection): Observable<Direction> {
    return this.http.post<Direction>('/api/directions', body);
  }

  patchDirection(id: string, body: DirectionPatch): Observable<Direction> {
    return this.http.patch<Direction>(directionUrl(id), body);
  }

  setStatus(id: string, body: StatusChange): Observable<Direction> {
    return this.http.post<Direction>(`${directionUrl(id)}/status`, body);
  }

  clearMark(id: string): Observable<Direction> {
    return this.http.post<Direction>(`${directionUrl(id)}/unmark`, {});
  }

  mergeDirection(id: string, into: string): Observable<Direction> {
    return this.http.post<Direction>(`${directionUrl(id)}/merge`, { into });
  }

  deleteDirection(id: string): Observable<void> {
    return this.http.delete<void>(directionUrl(id));
  }

  setOnboarding(patch: OnboardingPatch): Observable<Onboarding> {
    return this.http.patch<Onboarding>('/api/onboarding', patch);
  }

  addEvent(id: string, text: string): Observable<WorkEvent> {
    return this.http.post<WorkEvent>(`${directionUrl(id)}/events`, { text });
  }

  addTicket(id: string, key: string): Observable<Ticket> {
    return this.http.post<Ticket>(`${directionUrl(id)}/tickets`, { key });
  }

  removeTicket(id: string, key: string): Observable<void> {
    return this.http.delete<void>(`${directionUrl(id)}/tickets/${encodeURIComponent(key)}`);
  }

  addLink(id: string, body: NewLink): Observable<Link> {
    return this.http.post<Link>(`${directionUrl(id)}/links`, body);
  }

  setLinkDescription(id: string, url: string, description: string | null): Observable<Link> {
    return this.http.patch<Link>(`${directionUrl(id)}/links`, { url, description });
  }

  setQuickLinkDescription(groupId: string, url: string, description: string | null): Observable<QuickLink> {
    return this.http.patch<QuickLink>(`/api/link-groups/${encodeURIComponent(groupId)}/links`, { url, description });
  }

  createNote(body: NoteBody & { title: string }): Observable<Note> {
    return this.http.post<Note>('/api/notes', body);
  }

  patchNote(id: string, body: NoteBody): Observable<Note> {
    return this.http.patch<Note>(`/api/notes/${encodeURIComponent(id)}`, body);
  }

  deleteNote(id: string): Observable<void> {
    return this.http.delete<void>(`/api/notes/${encodeURIComponent(id)}`);
  }

  createColleague(body: NewColleague): Observable<Colleague> {
    return this.http.post<Colleague>('/api/colleagues', body);
  }

  patchColleague(id: string, body: ColleagueChange): Observable<Colleague> {
    return this.http.patch<Colleague>(`/api/colleagues/${encodeURIComponent(id)}`, body);
  }

  getCall(id: string): Observable<Call> {
    return this.http.get<Call>(`/api/calls/${encodeURIComponent(id)}`);
  }

  patchCall(id: string, body: CallChange): Observable<Call> {
    return this.http.patch<Call>(`/api/calls/${encodeURIComponent(id)}`, body);
  }

  searchTranscripts(query: string): Observable<{ id: string; snippet: string }[]> {
    return this.http.get<{ id: string; snippet: string }[]>('/api/call-search', { params: { q: query } });
  }

  searchCallWords(query: string): Observable<{ id: string; snippet: string }[]> {
    return this.http.get<{ id: string; snippet: string }[]>('/api/call-search', { params: { q: query, words: '1' } });
  }

  setCallRead(id: string, read: boolean): Observable<Call> {
    return this.http.post<Call>(`/api/calls/${encodeURIComponent(id)}/read`, { read });
  }

  setCallPromiseDone(callId: string, promiseId: string, done: boolean): Observable<Call> {
    return this.http.post<Call>(`/api/calls/${encodeURIComponent(callId)}/promises/${encodeURIComponent(promiseId)}`, { done });
  }

  openRecording(id: string): Observable<void> {
    return this.http.post<void>(`/api/calls/${encodeURIComponent(id)}/recording`, {});
  }

  deleteCall(id: string): Observable<void> {
    return this.http.delete<void>(`/api/calls/${encodeURIComponent(id)}`);
  }

  addAgreement(body: NewAgreement): Observable<Agreement> {
    return this.http.post<Agreement>('/api/agreements', body);
  }

  deleteAgreement(id: string): Observable<void> {
    return this.http.delete<void>(`/api/agreements/${encodeURIComponent(id)}`);
  }

  getBot(): Observable<BotView> {
    return this.http.get<BotView>('/api/bot');
  }

  setBotOn(on: boolean): Observable<BotView> {
    return this.http.post<BotView>('/api/bot', { on });
  }

  saveBotSettings(settings: Omit<BotSettings, 'on'>): Observable<BotView> {
    return this.http.put<BotView>('/api/bot/settings', settings);
  }

  saveBotStyle(style: string): Observable<BotView> {
    return this.http.put<BotView>('/api/bot/style', { style });
  }

  integrations(): Observable<IntegrationsView> {
    return this.http.get<IntegrationsView>('/api/integrations');
  }

  /** the server writes the setting and restarts */
  setIntegration(setting: IntegrationSetting, value: string): Observable<{ restarting: true }> {
    return this.http.put<{ restarting: true }>(`/api/integrations/${setting}`, { value });
  }

  /** the text of a profile file; the server checks and saves it and restarts */
  uploadProfile(text: string): Observable<ProfileUpload> {
    return this.http.put<ProfileUpload>('/api/profile', { text });
  }

  saveJiraCert(p12: string): Observable<IntegrationsView['jira']> {
    return this.http.put<IntegrationsView['jira']>('/api/integrations/jira/cert', { p12 });
  }

  saveJiraSecret(kind: SecretKind, value: string): Observable<IntegrationsView['jira']> {
    return this.http.put<IntegrationsView['jira']>('/api/integrations/jira/secret', { kind, value });
  }

  saveTalk(url: string, key: string): Observable<IntegrationsView['talk']> {
    return this.http.put<IntegrationsView['talk']>('/api/integrations/talk', key === '' ? { url } : { url, key });
  }

  saveChat(url: string, userId: string, token: string): Observable<IntegrationsView['chat']> {
    return this.http.put<IntegrationsView['chat']>('/api/integrations/chat', token === '' ? { url, userId } : { url, userId, token });
  }

  saveJenkins(host: string, user: string, token: string): Observable<IntegrationsView['jenkins']> {
    return this.http.put<IntegrationsView['jenkins']>('/api/integrations/jenkins', { host, user, token });
  }

  /** the Jenkins builds of the platforms' branch in every segment */
  builds(branch: string, platforms: readonly string[]): Observable<{ cells: BuildCell[] }> {
    return this.http.get<{ cells: BuildCell[] }>('/api/builds', { params: { branch, platform: [...platforms] } });
  }

  startBuilds(branch: string, cells: readonly { platform: string; segment: string }[]): Observable<{ cells: BuildCell[] }> {
    return this.http.post<{ cells: BuildCell[] }>('/api/builds', { branch, cells });
  }

  startAgent(request: AgentRequest): Observable<AgentRun> {
    return this.http.post<AgentRun>('/api/agent/runs', request);
  }

  getChatDirects(): Observable<ChatDirects> {
    return this.http.get<ChatDirects>('/api/chat/directs');
  }

  getJira(): Observable<JiraHealth> {
    return this.http.get<JiraHealth>('/api/jira');
  }

  refreshJira(): Observable<JiraHealth> {
    return this.http.post<JiraHealth>('/api/jira/refresh', null);
  }

  getUpdate(): Observable<UpdateStatus> {
    return this.http.get<UpdateStatus>('/api/update');
  }

  startUpdate(): Observable<{ run: UpdateRun }> {
    return this.http.post<{ run: UpdateRun }>('/api/update', null);
  }

  /** the window agrees to close: the prepared program takes the old one's place */
  replaceProgram(): Observable<{ run: UpdateRun }> {
    return this.http.post<{ run: UpdateRun }>('/api/update/shell', null);
  }

  dismissUpdateRun(): Observable<void> {
    return this.http.delete<void>('/api/update/run');
  }

  checkUpdate(): Observable<{ result: UpdateCheckResult; status: UpdateStatus }> {
    return this.http.post<{ result: UpdateCheckResult; status: UpdateStatus }>('/api/update/check', null);
  }

  /** reset: the run was stuck, its result is unknown */
  finishAgent(id: string, reset = false): Observable<AgentRun> {
    return this.http.post<AgentRun>(`/api/agent/runs/${encodeURIComponent(id)}/finish`, reset ? { reset: true } : null);
  }

  agentLauncher(): Observable<AgentLauncher> {
    return this.http.get<AgentLauncher>('/api/agent/launcher');
  }

  getBranches(): Observable<BranchesState> {
    return this.http.get<BranchesState>('/api/branches');
  }

  checkoutBranch(branch: string): Observable<BranchesState> {
    return this.http.post<BranchesState>('/api/branches/checkout', { branch });
  }

  branchPlace(name: string): Observable<{ place: BranchPlace }> {
    return this.http.get<{ place: BranchPlace }>('/api/agent/branch', { params: { name } });
  }

  openFile(file: NoteFile): Observable<void> {
    return this.http.post<void>('/api/open-file', file);
  }

  missingFiles(): Observable<{ missing: string[]; openable: boolean }> {
    return this.http.get<{ missing: string[]; openable: boolean }>('/api/note-files/missing');
  }

  removeLink(id: string, url: string): Observable<void> {
    return this.http.delete<void>(`${directionUrl(id)}/links`, { params: { url } });
  }

  addTodo(body: NewTodo): Observable<Todo> {
    return this.http.post<Todo>('/api/todos', body);
  }

  patchTodo(id: string, body: TodoPatch): Observable<Todo> {
    return this.http.patch<Todo>(todoUrl(id), body);
  }

  putTodoRepeat(id: string, days: RepeatDay[]): Observable<Todo> {
    return this.http.put<Todo>(`${todoUrl(id)}/repeat`, { days });
  }

  deleteTodoRepeat(id: string): Observable<Todo> {
    return this.http.delete<Todo>(`${todoUrl(id)}/repeat`);
  }

  postFocus(action: FocusAction, todoId?: string): Observable<FocusData> {
    return this.http.post<FocusData>('/api/focus', todoId === undefined ? { action } : { action, todoId });
  }

  moveTodo(id: string, index: number): Observable<void> {
    return this.http.post<void>(`${todoUrl(id)}/move`, { index });
  }

  deleteTodo(id: string): Observable<void> {
    return this.http.delete<void>(todoUrl(id));
  }

  addQuickLink(body: NewQuickLink): Observable<QuickLinkGroup> {
    return this.http.post<QuickLinkGroup>('/api/link-groups', body);
  }

  undo(): Observable<HistoryAnswer> {
    return this.http.post<HistoryAnswer>('/api/undo', null);
  }

  redo(): Observable<HistoryAnswer> {
    return this.http.post<HistoryAnswer>('/api/redo', null);
  }

  removeQuickLink(groupId: string, url: string): Observable<void> {
    return this.http.delete<void>(`/api/link-groups/${encodeURIComponent(groupId)}/links`, { params: { url } });
  }
}

/** where a handed task opens and which agents can take it */
export interface AgentLauncher {
  terminal: Terminal;
  codeRoot: string;
  agents: Agent[];
  defaultAgent: Agent;
  models: AgentModelView[];
}
