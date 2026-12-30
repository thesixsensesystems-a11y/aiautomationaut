export const INQUIRY_STATUS_COLOR: Record<string, string> = {
  new: 'orange', assigned: 'blue', contacted: 'teal', converted: 'green', rejected: 'gray',
};

export const CASE_STATUSES = ['new', 'contacted', 'in_progress', 'won', 'lost', 'closed'];
export const CASE_STATUS_COLOR: Record<string, string> = {
  new: 'orange', contacted: 'blue', in_progress: 'teal', won: 'green', lost: 'red', closed: 'gray',
};
