<script lang="ts">
  import { todosStore } from './stores.svelte';
  import EmptyState from './lib/EmptyState.svelte';
  import UsageTable from './lib/UsageTable.svelte';
  import ProjectUsageSection from './lib/ProjectUsageSection.svelte';
  import Icon from './lib/Icon.svelte';
  import AgentTree from './lib/AgentTree.svelte';
  import AgentStrip from './lib/AgentStrip.svelte';
  import UsageGauges from './lib/UsageGauges.svelte';
  import PendingQuestions from './lib/PendingQuestions.svelte';
  import TaskToolsBanner from './lib/TaskToolsBanner.svelte';
  import { buildTree, isHistoryNode } from './tree';

  let snapshot = $derived(todosStore.snapshot);
  // Alimenta o hint de lista defasada do main (condição cruza agentes).
  let hasRunningSubAgent = $derived(
    snapshot?.agents.some(a => !a.isMain && a.status === 'running') ?? false,
  );
  // Modelo atual do main — referência para o badge dos sub-agents (só difere = mostra).
  let mainModel = $derived(snapshot?.usage?.byAgent.find(a => a.isMain)?.currentModel);
</script>

<main class="ct-root">
  {#if todosStore.loading}
    <div class="loading">{todosStore.t('app.loading')}</div>
  {:else if todosStore.error}
    <div class="error">{todosStore.error}</div>
  {:else if !snapshot}
    <EmptyState reason="no-session" />
  {:else}
    <header class="top">
      <button
        class="session-btn"
        onclick={() => todosStore.pickSession()}
        title={`${snapshot.title}\n${snapshot.sessionId}`}
      >
        {#if snapshot.pinned}<span class="pin"><Icon name="pin" size={12} /></span>{/if}
        <span class="session-title">{snapshot.title}</span>
        <span class="caret"><Icon name="chevron" size={12} /></span>
      </button>
      <button class="ghost" onclick={() => todosStore.refresh()} title={todosStore.t('app.refresh')} aria-label={todosStore.t('app.refresh')}><Icon name="refresh" size={14} /></button>
    </header>
    <!-- Um erro de render em qualquer parte abaixo mostra o aviso no lugar do
         conteúdo, sem derrubar o painel; o cabeçalho (sessão e Atualizar) fica. -->
    <svelte:boundary onerror={(error) => console.error('[claude-todos] render', error)}>
    {#if snapshot.pendingQuestions}
      <PendingQuestions questions={snapshot.pendingQuestions} sessionId={snapshot.sessionId} />
    {/if}
    {#if snapshot.taskToolsOff && snapshot.agents.length > 0}
      <TaskToolsBanner />
    {/if}
    {#if snapshot.usage && todosStore.traits.usageSummary === 'gauges'}
      <UsageGauges usage={snapshot.usage} />
    {/if}
    {#if snapshot.usage}
      <UsageTable usage={snapshot.usage} bridge={snapshot.bridge} />
    {/if}
    <ProjectUsageSection />
    {#if snapshot.agents.length > 0}
      {#if todosStore.traits.agentStrip !== 'none'}
        <AgentStrip agents={snapshot.agents} variant={todosStore.traits.agentStrip} />
      {/if}
      <div class="agents">
        {#each buildTree(snapshot.agents) as root (root.agent.agentId)}
          <AgentTree node={root} usage={snapshot.usage} history={isHistoryNode(root)} {hasRunningSubAgent} {mainModel} />
        {/each}
      </div>
    {:else if snapshot.taskToolsOff}
      <div class="awaiting task-tools-off">
        <p class="awaiting-title">{todosStore.t('app.taskToolsOff.title')}</p>
        <p class="awaiting-sub">{todosStore.t('app.taskToolsOff.body')}</p>
        <button class="primary" onclick={() => todosStore.enableTaskTools()}>{todosStore.t('app.taskToolsOff.button')}</button>
        <p class="awaiting-hint">{todosStore.t('app.taskToolsOff.hint')}</p>
      </div>
    {:else}
      <div class="awaiting">
        <p class="awaiting-title">{todosStore.t('app.awaitingTitle')}</p>
        <p class="awaiting-sub">{todosStore.t('app.awaitingSubBefore')}<code>TodoWrite</code>{todosStore.t('app.awaitingSubAfter')}</p>
      </div>
    {/if}
    {#snippet failed(_error, reset)}
      <div class="error render-error">
        <p>{todosStore.t('app.renderError')}</p>
        <button class="primary" onclick={() => { todosStore.refresh(); reset(); }}>{todosStore.t('app.refresh')}</button>
      </div>
    {/snippet}
    </svelte:boundary>
  {/if}
</main>

<style>
  main {
    padding: var(--sp-2);
    height: 100vh;
    overflow-y: auto;
  }
  .top {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    justify-content: space-between;
    padding: var(--sp-1) var(--sp-1) var(--sp-2);
    font-size: 0.85em;
  }
  .session-btn {
    display: flex;
    align-items: center;
    gap: var(--sp-1);
    flex: 1;
    min-width: 0;
    background: transparent;
    border: 1px solid var(--ct-border);
    border-radius: var(--ct-control-radius, 5px);
    color: inherit;
    font: inherit;
    padding: 0.2rem var(--sp-2);
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease;
  }
  .session-btn:hover {
    background: var(--ct-hover);
    border-color: var(--ct-accent);
  }
  .session-title {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .pin, .caret { flex: none; display: inline-flex; }
  .pin { color: var(--ct-accent); }
  .caret { opacity: 0.65; transform: rotate(90deg); }
  .awaiting {
    padding: 1.25rem 1rem;
    text-align: center;
    color: var(--ct-muted);
  }
  .awaiting-title { font-size: 0.9rem; margin-bottom: 0.35rem; }
  .awaiting-sub { font-size: 0.8rem; opacity: 0.85; }
  .awaiting code {
    background: var(--ct-code-bg);
    padding: 1px 5px;
    border-radius: 3px;
    font-family: var(--ct-mono);
  }
  .primary {
    margin-top: 0.6rem;
    background: var(--ct-btn-bg);
    color: var(--ct-btn-fg);
    border: 1px solid transparent;
    border-radius: var(--ct-control-radius, 5px);
    padding: 0.35rem 0.8rem;
    font: inherit;
    cursor: pointer;
  }
  .primary:hover {
    background: var(--ct-btn-hover);
    filter: brightness(1.08);
  }
  .awaiting-hint { font-size: 0.72rem; opacity: 0.7; margin-top: 0.45rem; }
  .ghost {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: transparent;
    border: 1px solid var(--ct-border);
    color: inherit;
    padding: 0.25rem 0.4rem;
    border-radius: var(--ct-control-radius, 5px);
    cursor: pointer;
    transition: background 120ms ease, border-color 120ms ease;
  }
  .ghost:hover { background: var(--ct-hover); border-color: var(--ct-accent); }
  .loading, .error {
    padding: 1rem;
    text-align: center;
    color: var(--ct-muted);
  }
  .error { color: var(--ct-error); }
</style>
