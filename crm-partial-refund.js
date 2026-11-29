(() => {
  window.ImanCrmPartialRefund = {
    create({api, escapeHtml:escape, money, refresh}) {
      let current = null;
      const labels = {processing:'Needs verification', pending:'Pending with the bank', succeeded:'Refund issued',
        partially_succeeded:'Partly issued — review details', failed:'Refund failed', requires_action:'Needs attention', canceled:'Refund canceled', unsubmitted:'Not yet verified'};
      const terminal = status => ['succeeded','partially_succeeded','failed'].includes(status);
      function receiptMarkup(o) {
        if (!['succeeded','partially_succeeded'].includes(o.status)) return '';
        const notice=o.emailReceipt || {};
        const label={sent:'Sent with refund receipt attached',sending:'Sending or awaiting verification',uncertain:'Delivery needs verification',failed:'Not sent'}[notice.status] || 'Not sent';
        return `<p class="fine"><strong>Customer email:</strong> ${escape(label)}</p>${notice.error ? `<p role="status">${escape(notice.error)}</p>` : ''}${!['sent','sending','uncertain'].includes(notice.status) ? `<button type="button" class="crm-row-button" data-check-refund="${escape(o.id)}">Send refund receipt email</button>` : ''}`;
      }
      function historyMarkup(history) {
        return history.length ? `<div class="crm-refund-history"><h4>Refund history</h4>${history.map(o => `<div class="crm-refund-entry"><strong>${money(o.amountCents)} · ${escape(labels[o.status] || o.status)}</strong><p><strong>Reason:</strong> ${escape(o.reason)}</p><p class="fine">${escape(new Date(o.createdAt).toLocaleString())}</p>${o.allocations.map(p => `<p class="fine">${escape(p.label)} · ${escape(p.card)} · ${money(p.amountCents)} · ${escape(labels[p.status] || p.status)}</p>`).join('')}${o.lastError ? `<p role="status">${escape(o.lastError)}</p>` : ''}${receiptMarkup(o)}${!terminal(o.status) ? `<button type="button" class="crm-row-button" data-check-refund="${escape(o.id)}">Check refund status</button>` : ''}</div>`).join('')}</div>` : '';
      }
      function markup(booking) {
        if (booking.estimate?.payment?.provider === 'external' || booking.status === 'Cancelled') return '';
        const history = booking.estimate?.partialRefunds || [];
        const payment = booking.estimate?.payment || {};
        const eligible = booking.status === 'Completed' && ['paid','captured','fully_paid'].includes(payment.status)
          && Number(payment.remainingCents || 0) === 0 && !(booking.estimate?.addedServices || []).some(o=>!['captured','canceled','refunded'].includes(o.status));
        return `<div class="crm-refund-controls"><button type="button" class="crm-row-button" data-partial-refund${eligible ? '' : ' disabled'}>Partial refund</button>${eligible ? '<p class="fine">Refund collected payments while keeping the service Completed.</p>' : '<p class="fine">Available after the service is Completed and payment is collected.</p>'}${historyMarkup(history)}</div>`;
      }
      function close() {
        if (!current || current.busy) return;
        current.dialog.close(); current.dialog.remove(); current = null;
      }
      const call = (booking, body) => api('/api/crm/partial-refund',{method:'POST',body:JSON.stringify({bookingId:booking.id,...body})});
      async function open(booking) {
        if (current) return;
        const dialog = document.createElement('dialog');
        dialog.className = 'crm-dialog crm-refund-dialog';
        dialog.innerHTML = `<div class="crm-dialog-head"><div><p class="crm-eyebrow">Order ${escape(booking.orderNumber || booking.id)}</p><h2>Partial refund</h2><p>${escape(booking.clientName)}</p></div><button type="button" class="crm-dialog-close" data-close-refund aria-label="Close partial refund">×</button></div><div class="crm-dialog-body" data-refund-body><p role="status">Checking collected payments…</p></div>`;
        document.body.append(dialog);
        const c = current = {booking,dialog,busy:true};
        dialog.querySelector('[data-close-refund]').onclick=close;
        dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
        dialog.showModal();
        const view = dialog.querySelector('[data-refund-body]');
        try {
          const context = await call(booking,{operation:'context'});
          if (context.inProgress) {
            view.innerHTML = `<p>Check the existing refund before starting another one.</p>${historyMarkup(context.history)}`;
            bindChecks(c,view); return;
          }
          if (!context.availableCents) {view.innerHTML='<p>No collected payment remains available for a refund.</p>'+historyMarkup(context.history);return;}
          view.innerHTML = `<p>Available to refund: <strong>${money(context.availableCents)}</strong></p><form data-refund-form><div class="crm-refund-fields"><label>Refund amount ($)<input name="amount" type="number" inputmode="decimal" min="0.01" max="${(context.availableCents/100).toFixed(2)}" step="0.01" placeholder="0.00" required></label><label>Reason<textarea name="reason" rows="3" maxlength="500" placeholder="Explain the reason for this refund" required></textarea></label></div><p class="fine">The refund returns to the payment method originally charged. The customer receives an email with a refund receipt after the refund succeeds. The receipt includes this reason.</p><p data-refund-error role="status"></p><button class="crm-primary" type="submit">Review refund</button></form><div data-refund-review hidden></div>`;
          const form = view.querySelector('[data-refund-form]'), reviewView = view.querySelector('[data-refund-review]');
          form.onsubmit=async e=>{
            e.preventDefault(); if(c.busy)return;c.busy=true;
            const error = form.querySelector('[data-refund-error]'), button=form.querySelector('button');button.disabled=true;error.textContent='';
            const details={amount:form.elements.amount.value,reason:form.elements.reason.value};
            try {
              const review=await call(booking,{operation:'preview',...details});
              form.hidden=true; reviewView.hidden=false;
              reviewView.innerHTML=`<h3>Review refund</h3><dl class="crm-refund-review"><div><dt>Refund amount</dt><dd>${money(review.amountCents)}</dd></div><div><dt>Reason</dt><dd>${escape(review.reason)}</dd></div></dl><h4>Return to original payments</h4>${review.allocations.map(p=>`<p>${escape(p.label)} · ${escape(p.card)} <strong>${money(p.amountCents)}</strong></p>`).join('')}<p>Remaining refundable after this request: <strong>${money(review.remainingRefundableCents)}</strong></p><p>The booking stays Completed. The customer receives a refund confirmation email with the receipt attached after the refund succeeds.</p><p data-refund-result role="status"></p><div class="crm-booking-edit-actions"><button type="button" class="crm-row-button" data-refund-back>Back</button><button type="button" class="crm-primary" data-refund-confirm>Confirm ${money(review.amountCents)} refund</button></div>`;
              const back=reviewView.querySelector('[data-refund-back]'), confirm=reviewView.querySelector('[data-refund-confirm]');
              back.onclick=()=>{if(c.busy)return;form.hidden=false;reviewView.hidden=true;form.elements.amount.focus();};
              confirm.onclick=async()=>{
                if(c.busy)return;c.busy=true;confirm.disabled=true;back.disabled=true;
                const status=reviewView.querySelector('[data-refund-result]');status.textContent='Submitting refund…';
                try {
                  const result=await call(booking,{operation:'confirm',confirm:true,...details,id:review.id,expires:review.expires,reviewKey:review.reviewKey});
                  showResult(c,view,result.operation);
                  await refresh(booking.id);
                } catch(err) {status.textContent=err.message;confirm.textContent='Check or retry this refund';confirm.disabled=false;}
                finally{c.busy=false;}
              };
              confirm.focus();
            } catch(err) {error.textContent=err.message;}
            finally{c.busy=false;button.disabled=false;}
          };
          form.elements.amount.focus();
        } catch(error) {view.innerHTML=`<p role="status">${escape(error.message)}</p>`;}
        finally {c.busy=false;}
      }
      function showResult(c,view,operation) {
        view.innerHTML=historyMarkup([operation])+`<button type="button" class="crm-row-button" data-refund-done>Close</button>`;
        view.querySelector('[data-refund-done]').onclick=close;
        bindChecks(c,view);
      }
      function bindChecks(c,view) {
        view.querySelectorAll('[data-check-refund]').forEach(button=>{button.onclick=async()=>{
          if(c.busy)return;c.busy=true;button.disabled=true;
          try {const result=await call(c.booking,{operation:'check',id:button.dataset.checkRefund});showResult(c,view,result.operation);await refresh(c.booking.id);}
          catch(err){button.textContent=err.message;button.disabled=false;}
          finally{c.busy=false;}
        };});
      }
      async function check(booking,button) {
        button.disabled=true;
        try {await call(booking,{operation:'check',id:button.dataset.checkRefund});await refresh(booking.id);}
        finally{button.disabled=false;}
      }
      return {markup,open,check};
    }
  };
})();
