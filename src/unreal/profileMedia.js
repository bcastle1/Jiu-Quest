// Keep the finished take and level gi frames on Pages. Larger sheets and
// tilted gi frames come from the exact same Git revision as the release.
// Local builds, release candidates and forks use their own public files.
export function profileAsset(path, revision = import.meta.env?.VITE_JQ_PROFILE_SOURCE) {
  const local = '/assets/profile-orbit/' + path;
  if (!revision || !/^[a-f0-9]{40}$/.test(revision)) return local;
  if (!/^(?:(?:heads|native|styles|beards)\/|cloth\/(?:-8|10|20|30)-)/.test(path)) return local;
  return 'https://raw.githubusercontent.com/bcastle1/Jiu-Quest/' + revision + '/public' + local;
}
