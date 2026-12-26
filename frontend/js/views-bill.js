/* NimbusLab — tenant "My bill" view. */
import { api } from './api.js';
import { esc, fmtDateTime, icons } from './util.js';
import { pageHead, hydrate } from './components.js';
import { renderBillHTML } from './views-admin.js';

export const billView = {
  autoRefresh: true,
  async render(root, ctx) {
    const bill = await api.get(`/api/tenants/${ctx.user.tenantId}/bill`);
    const running = bill.vms.reduce((n, v) => n + v.periods.filter((p) => p.ongoing).length, 0);

    root.innerHTML = `
      ${pageHead({
        eyebrow: `Tenant / ${esc(bill.tenant.name)} / Billing`,
        title: 'What you used.',
        sub: `Metered from the event log: each VM is billed only for its <b>Running</b> periods (start → stop), never for the time since it was created. ${running ? `<b>${running}</b> period${running === 1 ? '' : 's'} still open.` : 'No periods are open right now.'}`,
        actions: `<button class="btn" id="bill-refresh">${icons.refresh}Refresh</button>`,
      })}

      ${renderBillHTML(bill)}

      <div class="grid g3 mt-32">
        <div class="card">
          <span class="label label--ink">01 · Running time only</span>
          <p class="small muted mt-8">A VM that is Stopped keeps its host slot but adds nothing to the bill. Creation time is never used as a start time — only a <span class="mono">vm.start</span> event opens a period.</p>
        </div>
        <div class="card">
          <span class="label label--ink">02 · Two meters</span>
          <p class="small muted mt-8">Every second a VM runs, ${esc(bill.symbol)}${bill.rates.perVcpuHour} per vCPU-hour and ${esc(bill.symbol)}${bill.rates.perGbHour} per GB-hour are accrued. Migrations do not interrupt a period.</p>
        </div>
        <div class="card">
          <span class="label label--ink">03 · Rebuilt on request</span>
          <p class="small muted mt-8">This statement was generated at ${esc(fmtDateTime(bill.generatedAt))} by folding your tenant's event log. Reloading it later replays the same periods, plus any still open.</p>
        </div>
      </div>

      <footer class="site-foot">
        <span>NimbusLab · Mini IaaS Console</span>
        <span>Bills are simulated — no real money is charged</span>
        <span>₹3 / vCPU-h + ₹0.50 / GB-h</span>
      </footer>`;

    hydrate(root);
    document.getElementById('bill-refresh')?.addEventListener('click', () => ctx.refresh());
  },
};
