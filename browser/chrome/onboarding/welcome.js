document.getElementById('btn-start').addEventListener('click', () => {
  window.close();
});

// Optional scholarly API permissions
const grantBtn = document.getElementById('btn-grant-api');
if (grantBtn) {
  // Check if already granted
  IbidUtils.hasScholarlyAccess().then((granted) => {
    if (granted) {
      grantBtn.textContent = 'Access granted';
      grantBtn.disabled = true;
      grantBtn.classList.add('opacity-50');
    }
  });

  grantBtn.addEventListener('click', async () => {
    const granted = await IbidUtils.requestScholarlyAccess();
    if (granted) {
      grantBtn.textContent = 'Access granted';
      grantBtn.disabled = true;
      grantBtn.classList.add('opacity-50');
    }
  });
}
