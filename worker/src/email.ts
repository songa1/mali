export interface ReportEmailPayload {
  to: string;
  name: string;
  periodLabel: string;
  currency: string;
  earned: string;
  spent: string;
  net: string;
  overBudgetItems: Array<{ title: string; overBy: string }>;
  missedIncome: Array<{ streamName: string; expected: string }>;
  outstandingDebts: Array<{ personName: string; remaining: string }>;
  appUrl: string;
}

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildReportEmailHtml(p: ReportEmailPayload): string {
  const safeAppUrl = escapeHtml(p.appUrl);
  const overRows = p.overBudgetItems
    .map(
      (i) =>
        `<tr><td style="padding:6px 0;color:#1E293B;">${escapeHtml(i.title)}</td><td style="padding:6px 0;text-align:right;color:#DC2626;font-weight:600;">+${escapeHtml(i.overBy)}</td></tr>`,
    )
    .join('');

  const missedRows = p.missedIncome
    .map(
      (m) =>
        `<tr><td style="padding:6px 0;color:#1E293B;">${escapeHtml(m.streamName)}</td><td style="padding:6px 0;text-align:right;color:#D97706;">${escapeHtml(m.expected)}</td></tr>`,
    )
    .join('');

  const debtRows = p.outstandingDebts
    .map(
      (d) =>
        `<tr><td style="padding:6px 0;color:#1E293B;">${escapeHtml(d.personName)}</td><td style="padding:6px 0;text-align:right;font-weight:600;">${escapeHtml(d.remaining)}</td></tr>`,
    )
    .join('');

  return `<!doctype html>
<html>
<body style="margin:0;padding:24px;background:#F7F8FA;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#0F172A;">
  <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:16px;padding:24px;">
    <tr>
      <td>
        <div style="font-size:18px;font-weight:700;color:#0D7A5F;">Mali</div>
        <div style="font-size:13px;color:#64748B;margin-top:4px;">${escapeHtml(p.periodLabel)} summary for ${escapeHtml(p.name)}</div>
      </td>
    </tr>
    <tr>
      <td style="padding-top:20px;">
        <table width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #F1F5F9;border-bottom:1px solid #F1F5F9;padding:16px 0;">
          <tr>
            <td width="33%"><div style="font-size:11px;color:#64748B;">Earned</div><div style="font-size:16px;font-weight:700;color:#16A34A;margin-top:4px;">${escapeHtml(p.earned)}</div></td>
            <td width="33%"><div style="font-size:11px;color:#64748B;">Spent</div><div style="font-size:16px;font-weight:700;color:#0F172A;margin-top:4px;">${escapeHtml(p.spent)}</div></td>
            <td width="33%"><div style="font-size:11px;color:#64748B;">Net</div><div style="font-size:16px;font-weight:700;color:#0D7A5F;margin-top:4px;">${escapeHtml(p.net)}</div></td>
          </tr>
        </table>
      </td>
    </tr>
    ${
      overRows
        ? `<tr><td style="padding-top:16px;"><div style="font-size:12px;font-weight:700;color:#64748B;margin-bottom:6px;">Over budget</div><table width="100%" style="font-size:13px;">${overRows}</table></td></tr>`
        : ''
    }
    ${
      missedRows
        ? `<tr><td style="padding-top:16px;"><div style="font-size:12px;font-weight:700;color:#64748B;margin-bottom:6px;">Missed income</div><table width="100%" style="font-size:13px;">${missedRows}</table></td></tr>`
        : ''
    }
    ${
      debtRows
        ? `<tr><td style="padding-top:16px;"><div style="font-size:12px;font-weight:700;color:#64748B;margin-bottom:6px;">Outstanding debts</div><table width="100%" style="font-size:13px;">${debtRows}</table></td></tr>`
        : ''
    }
    <tr>
      <td style="padding-top:24px;">
        <a href="${safeAppUrl}" style="display:inline-block;background:#0D7A5F;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:600;padding:12px 20px;border-radius:10px;">Open Mali</a>
        <div style="margin-top:14px;font-size:11px;color:#94A3B8;">
          Manage report frequency in <a href="${safeAppUrl}/me" style="color:#64748B;">Me &rarr; Reports</a>.
        </div>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendResendEmail(params: {
  apiKey: string;
  from: string;
  to: string;
  subject: string;
  html: string;
}): Promise<void> {
  if (!params.apiKey) return;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: params.from,
      to: [params.to],
      subject: params.subject,
      html: params.html,
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Resend API error (${res.status}): ${errText}`);
  }
}
