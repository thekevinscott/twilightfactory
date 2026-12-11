import { linked } from '/links.js';

// The terminal's error rows (mod/hooks/failure-rows.tsx): the one place a failure's own text shows (#839).
export const failureRows = ({ failureDetail, noticeDetail }) => {
  const detail = failureDetail ?? noticeDetail;
  if (!detail) {
    return '';
  }
  return `<div class="failure-rows tone-error"><div class="heading">ERROR</div><div class="detail">${linked(detail)}</div></div>`;
};
