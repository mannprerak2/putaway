<script>
    import { getContext } from "svelte";

    export let count = 0;
    export let searchQuery = "";
    export let duplicatesOnly = false;

    const { close } = getContext("simple-modal");

    const confirmClose = () => {
        close(true);
    };

    const cancelClose = () => {
        close(false);
    };
</script>

<style>
    .modal-title {
        font-size: 1.15rem;
        font-weight: 500;
        line-height: 1.45;
        margin-bottom: 24px;
        color: var(--txt);
        padding: 4px;
        word-break: break-word;
    }

    .modal-bottom-bar {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
    }

    .cancel-btn {
        border: 1px solid var(--outline-btn-border);
        border-radius: 8px;
        color: var(--txt);
        background: transparent;
        padding: 8px 18px;
        font-size: 0.9rem;
        font-weight: 500;
        transition: all 0.2s ease;
    }

    .cancel-btn:hover {
        background: var(--outline-btn-hover);
        border-color: var(--icon-color);
    }

    .danger-btn {
        background-color: var(--danger);
        border-radius: 8px;
        color: white;
        padding: 8px 20px;
        font-size: 0.9rem;
        font-weight: 600;
        text-align: center;
        transition: all 0.2s ease;
        border: none;
        box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
    }

    .danger-btn:hover {
        background-color: var(--danger-hover);
        box-shadow: 0 4px 10px rgba(220, 38, 38, 0.2);
        transform: translateY(-1px);
    }

    .danger-btn:active {
        transform: translateY(0);
    }
</style>

<main>
    <div class="modal-title">
        {#if duplicatesOnly}
            Are you sure you want to close <strong>{count}</strong> duplicate {count === 1 ? "tab" : "tabs"} (keeping 1 tab per URL)?
        {:else if searchQuery}
            Are you sure you want to close <strong>{count}</strong> {count === 1 ? "tab" : "tabs"} matching <strong>"{searchQuery}"</strong>?
        {:else}
            Are you sure you want to close all <strong>{count}</strong> open {count === 1 ? "tab" : "tabs"}?
        {/if}
    </div>
    <div class="modal-bottom-bar">
        <button type="button" class="cancel-btn pointer" onclick={cancelClose}>Cancel</button>
        <!-- svelte-ignore a11y_autofocus -->
        <button type="button" class="danger-btn pointer" onclick={confirmClose} autofocus>
            Close {count} {count === 1 ? "Tab" : "Tabs"}
        </button>
    </div>
</main>
