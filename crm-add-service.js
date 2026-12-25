(() => {
  window.ImanCrmAddService = {
    create({ api, escapeHtml: escape, money, refresh }) {
      let current = null;
      const canAdd = b => ['Confirmed','Cleaner assigned'].includes(b.status) && Date.parse(b.schedule) > Date.now();
      function markup(booking) {
        const orders = booking.estimate?.addedServices || [];
        if (!canAdd(booking) && !orders.length) return '';
        return `<section class="crm-detail-section"><h3>Added services</h3>${canAdd(booking) ? '<button type="button" class="crm-primary" data-add-service> Add service</button><p class="fine">Extend this appointment with no gap between services. The added amount is held until completion.</p>' : ''}${orders.map(o => `<div class="crm-added-service-order"><strong>${escape(o.quote.pkg.serviceLabel)} · ${money(o.amountCents)}</strong><p>${escape(String(o.workHours))} total work-hours · ${escape(o.status.replaceAll('_',' '))}${o.status === 'authorized' ? ' (not paid)' : ''}</p>${o.captureBefore && o.status === 'authorized' ? `<p class="fine">Hold expires: ${escape(new Date(o.captureBefore).toLocaleString())}</p>` : ''}${o.lastError ? `<p role="status">${escape(o.lastError)}</p>` : ''}${Object.entries(o.notices || {}).map(([channel,n])=>`<p class="fine">${channel === 'email' ? 'Email' : 'Text'}: ${escape(n.status)}</p>`).join('')}${(o.kind === 'visit_revision' ? o.status === 'authorizing' : ['authorizing','authorized'].includes(o.status)) ? `<button type="button" class="crm-row-button" data-added-action="retry" data-added-id="${escape(o.id)}">${o.status === 'authorizing' ? 'Check authorization' : 'Retry missing confirmation'}</button>` : ''}${!(o.kind === 'visit_revision' && o.status === 'authorizing') && !['captured','capturing','canceled','refunded'].includes(o.status) ? `<button type="button" class="crm-row-button" data-added-action="remove" data-added-id="${escape(o.id)}">Remove service & release hold</button>` : ''}</div>`).join('')}</section>`;
      }
      function close() {
        if (!current || current.busy) return;
        current.dialog.close(); current.dialog.remove(); current = null;
      }
      async function open(booking) {
        if (current) return;
        const context = await api('/api/crm/add-service', {method:'POST',body:JSON.stringify({bookingId:booking.id,operation:'context'})});
        const dialog = document.createElement('dialog');
        dialog.className = 'crm-dialog crm-add-service-dialog';
        const channel = crypto.randomUUID();
        dialog.innerHTML = `<div class="crm-dialog-head"><div><p class="crm-eyebrow">Order ${escape(booking.orderNumber || booking.id)}</p><h2>Add service</h2><p>${escape(booking.clientName)} · ${escape(booking.address)}</p></div><button type="button" class="crm-dialog-close" data-close-added aria-label="Close add service">×</button></div><iframe title="Quote the added cleaning service" src="./book-now.html?crmAddService=${encodeURIComponent(channel)}"></iframe><div class="crm-dialog-body" data-added-review hidden></div>`;
        document.body.append(dialog);
        current = {booking,context,channel,dialog,frame:dialog.querySelector('iframe'),busy:false,review:null,draft:null};
        dialog.querySelector('[data-close-added]').addEventListener('click',close);
        dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
        dialog.showModal();
      }
      window.addEventListener('message', async event => {
        const c = current;
        if (!c || event.origin !== location.origin || event.source !== c.frame.contentWindow || event.data?.channel !== c.channel) return;
        const reply = data => c.frame.contentWindow.postMessage({...data,channel:c.channel},location.origin);
        if (event.data.type === 'crm-quote-ready') { reply({type:'crm-quote-context',context:c.context}); return; }
        if (event.data.type === 'crm-quote-close') { close(); return; }
        if (event.data.type === 'crm-quote-step') { c.dialog.scrollTop = 0; return; }
        if (event.data.type === 'crm-quote-resize') {
          const height = event.data.height;
          if (Number.isFinite(height) && height > 0) c.frame.style.height = `${Math.min(30000, Math.ceil(height))}px`;
          return;
        }
        if (event.data.type !== 'crm-quote-review' || c.busy) return;
        c.busy = true;
        try {
          const draft = event.data.draft;
          const review = await api('/api/crm/add-service',{method:'POST',body:JSON.stringify({bookingId:c.booking.id,operation:'preview',draft})});
          if (current !== c) return;
          c.review = review; c.draft = draft; c.frame.hidden = true; c.dialog.scrollTop = 0;
          const view = c.dialog.querySelector('[data-added-review]'); view.hidden=false;
          const pkg = review.package, discount = pkg.promoDiscount;
          const rows = review.pricingRows?.length ? review.pricingRows : [[pkg.serviceLabel, money(pkg.subtotalCents)]];
          const hourlyCalculation = pkg.serviceKey === 'hourly'
            ? `<p class="fine">${escape(String(pkg.manHours))} work-hours × ${money(Math.round(pkg.manHourRate * 100))} = ${money(pkg.originalTotalCents ?? pkg.priceCents)} before discount (tax included).</p>` : '';
          const discountRows = discount?.amountCents > 0
            ? `<div><dt>${escape(discount.label)} (${escape(String(discount.percent))}%)</dt><dd>−${money(discount.amountCents)}</dd></div><div><dt>Subtotal after discount</dt><dd>${money(pkg.discountedSubtotalCents)}</dd></div>` : '';
          const priceBreakdown = `<section class="crm-added-price-section" aria-label="Added service price breakdown"><h4>Price breakdown</h4>${hourlyCalculation}<p class="fine">Service and extras shown before tax.</p><dl class="crm-added-price-breakdown" data-added-price-items>${rows.map(([label,value])=>`<div><dt>${escape(label)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl><dl class="crm-added-price-breakdown" data-added-price-totals><div><dt>Subtotal before discount</dt><dd>${money(pkg.subtotalCents)}</dd></div>${discountRows}<div><dt>Sales tax</dt><dd>${money(pkg.taxCents)}</dd></div><div class="crm-added-price-total"><dt>Total to place on hold (including tax)</dt><dd>${money(review.amountCents)}</dd></div></dl>${discount?.amountCents > 0 ? '<p class="fine">The 5% returning-customer discount is applied automatically.</p>' : ''}</section>`;

          view.innerHTML = `<h3>Review added service</h3><p><strong>${escape(review.package.serviceLabel)}</strong> · ${escape(String(review.package.manHours))} total work-hours</p>${priceBreakdown}<div class="crm-detail-grid"><div class="crm-detail"><span>Added service, including tax</span><strong>${money(review.amountCents)}</strong></div><div class="crm-detail"><span>Updated booking total</span><strong>${money(review.totals.total + review.amountCents)}</strong></div><div class="crm-detail"><span>Already paid</span><strong>${money(review.totals.paid)}</strong></div><div class="crm-detail"><span>Remaining after addition</span><strong>${money(review.totals.remaining + review.amountCents)}</strong></div></div><p>The same team continues directly into the added service, with no gap. This adds ${escape(String(review.durationHours))} ${review.durationHours === 1 ? 'hour' : 'hours'} to this appointment.</p><p>Payment method: <strong>${escape(review.card)}</strong></p><p>${money(review.amountCents)} will be placed on hold. It will be collected only when you mark this booking Completed. The customer receives an updated invoice and booking record by email and a text confirmation.</p><p class="fine">If the bank's hold expires before completion, the CRM will require a new authorization.</p><p data-added-status role="status"></p><div class="crm-booking-edit-actions"><button type="button" class="crm-row-button" data-added-back>Back to questions</button><button type="button" class="crm-primary" data-added-confirm>Confirm & place ${money(review.amountCents)} hold</button></div>`;
          view.querySelector('[data-added-back]').onclick=()=>{if(c.busy)return;view.hidden=true;c.frame.hidden=false;reply({type:'crm-quote-edit'});};
          view.querySelector('[data-added-confirm]').onclick=async()=>{
            if(c.busy)return;c.busy=true;
            const button=view.querySelector('[data-added-confirm]');button.disabled=true;
            const status=view.querySelector('[data-added-status]');status.textContent='Reserving time and authorizing the hold…';
            try {
              const result=await api('/api/crm/add-service',{method:'POST',body:JSON.stringify({bookingId:c.booking.id,operation:'confirm',confirm:true,id:review.id,expires:review.expires,reviewKey:review.reviewKey,draft})});
              if(result.order.status!=='authorized')throw new Error(result.order.lastError || 'The hold was not authorized. Check the added-service history.');
              c.busy=false;close();await refresh(c.booking.id);
            } catch(error){status.textContent=error.message;button.textContent='Check this authorization';}
            finally{c.busy=false;button.disabled=false;}
          };
        } catch(error){reply({type:'crm-quote-error',message:error.message});}
        finally{c.busy=false;}
      });
      async function action(booking, button) {
        const operation=button.dataset.addedAction;
        if(operation==='remove' && !window.confirm('Remove this added service and release its unpaid hold?'))return;
        button.disabled=true;
        try { await api('/api/crm/add-service',{method:'POST',body:JSON.stringify({bookingId:booking.id,operation,id:button.dataset.addedId})});await refresh(booking.id); }
        finally {button.disabled=false;}
      }
      return {markup,open,action};
    }
  };
})();
