using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Threading;
using System.Windows.Forms;

namespace Vault
{
    public class SetupWizardForm : Form
    {
        private readonly string _rootDir;
        private int _pageIndex = 0;

        // Navigation
        private Button _btnBack;
        private Button _btnNext;
        private Button _btnCancel;

        // Page panels
        private Panel _pageWelcome;
        private Panel _pageOptions;
        private Panel _pageProgress;
        private Panel _pageFinish;

        // Options
        private CheckBox _chkDesktop;
        private CheckBox _chkStartMenu;
        private CheckBox _chkStartup;
        private CheckBox _chkLaunchAfter;

        // Progress
        private ProgressBar _progressBar;
        private TextBox _logBox;
        private Label _statusLabel;
        private Label _etaLabel;
        private DateTime _installStartUtc;
        private int _currentPercent = 0;
        private Process _setupProcess;
        private bool _setupSucceeded = false;

        public SetupWizardForm(string rootDir)
        {
            _rootDir = rootDir;
            InitializeUi();
            ShowPage(0);
        }

        private void InitializeUi()
        {
            Text = "Vault Setup";
            Size = new Size(560, 420);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = SystemColors.Control;

            string icoPath = Path.Combine(_rootDir, @"vault-app\assets\icons\setup.ico");
            if (File.Exists(icoPath))
            {
                try { Icon = new Icon(icoPath); } catch { }
            }

            // Bottom navigation bar
            Panel navPanel = new Panel
            {
                Dock = DockStyle.Bottom,
                Height = 52,
                BackColor = SystemColors.Control
            };
            Label divider = new Label
            {
                Dock = DockStyle.Top,
                Height = 1,
                BorderStyle = BorderStyle.Fixed3D
            };
            navPanel.Controls.Add(divider);

            _btnCancel = new Button { Text = "Cancel", Size = new Size(85, 28), Location = new Point(450, 12) };
            _btnNext = new Button { Text = "Next >", Size = new Size(85, 28), Location = new Point(358, 12) };
            _btnBack = new Button { Text = "< Back", Size = new Size(85, 28), Location = new Point(268, 12) };

            _btnBack.Click += (s, e) => ShowPage(_pageIndex - 1);
            _btnNext.Click += OnNextClicked;
            _btnCancel.Click += OnCancelClicked;

            navPanel.Controls.AddRange(new Control[] { _btnBack, _btnNext, _btnCancel });
            Controls.Add(navPanel);

            BuildWelcomePage();
            BuildOptionsPage();
            BuildProgressPage();
            BuildFinishPage();
        }

        private Image LoadCrispIconBitmap(string icoPath, int size)
        {
            if (!File.Exists(icoPath)) return null;
            try
            {
                using (Icon ico = new Icon(icoPath, new Size(48, 48)))
                using (Bitmap src = ico.ToBitmap())
                {
                    Bitmap dst = new Bitmap(size, size);
                    using (Graphics g = Graphics.FromImage(dst))
                    {
                        g.InterpolationMode = InterpolationMode.NearestNeighbor;
                        g.PixelOffsetMode = PixelOffsetMode.Half;
                        g.DrawImage(src, new Rectangle(0, 0, size, size));
                    }
                    return dst;
                }
            }
            catch { return null; }
        }

        private void BuildWelcomePage()
        {
            _pageWelcome = new Panel { Dock = DockStyle.Fill, BackColor = Color.White };

            Panel sidebar = new Panel
            {
                Dock = DockStyle.Left,
                Width = 160,
                BackColor = Color.FromArgb(24, 32, 48)
            };

            string setupIco = Path.Combine(_rootDir, @"vault-app\assets\icons\setup.ico");
            string vaultIco = Path.Combine(_rootDir, @"vault-app\assets\icons\vault.ico");
            Image setupBmp = LoadCrispIconBitmap(setupIco, 64);
            Image vaultBmp = LoadCrispIconBitmap(vaultIco, 48);

            if (setupBmp != null)
            {
                PictureBox picSetup = new PictureBox
                {
                    Image = setupBmp,
                    Size = new Size(64, 64),
                    Location = new Point(48, 48),
                    SizeMode = PictureBoxSizeMode.Normal,
                    BackColor = Color.Transparent
                };
                sidebar.Controls.Add(picSetup);
            }
            if (vaultBmp != null)
            {
                PictureBox picVault = new PictureBox
                {
                    Image = vaultBmp,
                    Size = new Size(48, 48),
                    Location = new Point(56, 126),
                    SizeMode = PictureBoxSizeMode.Normal,
                    BackColor = Color.Transparent
                };
                sidebar.Controls.Add(picVault);
            }

            Label brand = new Label
            {
                Text = "VAULT\nSETUP",
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 14, FontStyle.Bold),
                TextAlign = ContentAlignment.TopCenter,
                Location = new Point(10, 190),
                Size = new Size(140, 60)
            };
            sidebar.Controls.Add(brand);

            Label title = new Label
            {
                Text = "Welcome to Vault Setup",
                Font = new Font("Segoe UI", 14, FontStyle.Bold),
                Location = new Point(182, 28),
                Size = new Size(340, 32)
            };
            Label desc = new Label
            {
                UseMnemonic = false,
                Text = "This wizard will install Vault and configure your local environment:\n\n" +
                       "  • Python 3.10+ & isolated virtual environment\n" +
                       "  • Node.js 18+ & production frontend bundle\n" +
                       "  • Local-first Markdown & SQLite workspace\n" +
                       "  • Desktop & Start Menu shortcuts\n\n" +
                       "Click Next to choose installation options.",
                Font = new Font("Segoe UI", 9.5f),
                Location = new Point(182, 74),
                Size = new Size(345, 220)
            };

            _pageWelcome.Controls.AddRange(new Control[] { title, desc, sidebar });
            Controls.Add(_pageWelcome);
        }

        private void BuildOptionsPage()
        {
            _pageOptions = new Panel { Dock = DockStyle.Fill, BackColor = SystemColors.Control };

            Panel header = new Panel { Dock = DockStyle.Top, Height = 64, BackColor = Color.White };
            Label hTitle = new Label
            {
                Text = "Select Additional Tasks",
                Font = new Font("Segoe UI", 11, FontStyle.Bold),
                Location = new Point(20, 10),
                Size = new Size(400, 22)
            };
            Label hSub = new Label
            {
                Text = "Choose which shortcuts and startup options you want to create.",
                Font = new Font("Segoe UI", 9f),
                Location = new Point(20, 34),
                Size = new Size(460, 20)
            };
            header.Controls.AddRange(new Control[] { hTitle, hSub });

            _chkDesktop = new CheckBox
            {
                Text = "Create a Desktop shortcut (Vault)",
                Checked = true,
                Location = new Point(32, 92),
                Size = new Size(440, 24),
                Font = new Font("Segoe UI", 9.5f)
            };
            _chkStartMenu = new CheckBox
            {
                Text = "Create a Start Menu shortcut",
                Checked = true,
                Location = new Point(32, 126),
                Size = new Size(440, 24),
                Font = new Font("Segoe UI", 9.5f)
            };
            _chkStartup = new CheckBox
            {
                Text = "Launch Vault automatically when Windows starts",
                Checked = false,
                Location = new Point(32, 160),
                Size = new Size(440, 24),
                Font = new Font("Segoe UI", 9.5f)
            };
            _chkLaunchAfter = new CheckBox
            {
                Text = "Launch Vault after installation completes",
                Checked = true,
                Location = new Point(32, 206),
                Size = new Size(440, 24),
                Font = new Font("Segoe UI", 9.5f)
            };

            _pageOptions.Controls.AddRange(new Control[] { header, _chkDesktop, _chkStartMenu, _chkStartup, _chkLaunchAfter });
            Controls.Add(_pageOptions);
        }

        private void BuildProgressPage()
        {
            _pageProgress = new Panel { Dock = DockStyle.Fill, BackColor = SystemColors.Control };

            Panel header = new Panel { Dock = DockStyle.Top, Height = 64, BackColor = Color.White };
            Label hTitle = new Label
            {
                Text = "Installing Vault",
                Font = new Font("Segoe UI", 11, FontStyle.Bold),
                Location = new Point(20, 10),
                Size = new Size(400, 22)
            };
            _statusLabel = new Label
            {
                Text = "Preparing environment and installing dependencies...",
                Font = new Font("Segoe UI", 9f),
                Location = new Point(20, 34),
                Size = new Size(480, 20)
            };
            header.Controls.AddRange(new Control[] { hTitle, _statusLabel });

            _progressBar = new ProgressBar
            {
                Location = new Point(20, 76),
                Size = new Size(504, 22),
                Minimum = 0,
                Maximum = 100,
                Value = 0,
                Style = ProgressBarStyle.Continuous
            };
            _etaLabel = new Label
            {
                Text = "0% — Initializing...",
                Font = new Font("Segoe UI", 8.5f),
                Location = new Point(20, 102),
                Size = new Size(504, 18)
            };
            _logBox = new TextBox
            {
                Location = new Point(20, 124),
                Size = new Size(504, 190),
                Multiline = true,
                ReadOnly = true,
                ScrollBars = ScrollBars.Vertical,
                Font = new Font("Consolas", 8.5f),
                BackColor = Color.FromArgb(18, 22, 28),
                ForeColor = Color.FromArgb(220, 230, 240)
            };

            _pageProgress.Controls.AddRange(new Control[] { header, _progressBar, _etaLabel, _logBox });
            Controls.Add(_pageProgress);
        }

        private void BuildFinishPage()
        {
            _pageFinish = new Panel { Dock = DockStyle.Fill, BackColor = Color.White };

            Label title = new Label
            {
                Text = "Vault Setup Completed",
                Font = new Font("Segoe UI", 14, FontStyle.Bold),
                Location = new Point(30, 40),
                Size = new Size(460, 32)
            };
            Label desc = new Label
            {
                Text = "Vault has been installed and configured on your computer.\n\n" +
                       "You can launch Vault anytime using vault.exe or the shortcuts you selected.\n\n" +
                       "Click Finish to exit Setup.",
                Font = new Font("Segoe UI", 9.5f),
                Location = new Point(30, 88),
                Size = new Size(470, 160)
            };

            _pageFinish.Controls.AddRange(new Control[] { title, desc });
            Controls.Add(_pageFinish);
        }

        private void ShowPage(int idx)
        {
            _pageIndex = idx;
            _pageWelcome.Visible = idx == 0;
            _pageOptions.Visible = idx == 1;
            _pageProgress.Visible = idx == 2;
            _pageFinish.Visible = idx == 3;

            _btnBack.Enabled = idx == 1;
            _btnNext.Enabled = idx != 2;
            _btnCancel.Enabled = idx != 3;

            if (idx == 0) _btnNext.Text = "Next >";
            else if (idx == 1) _btnNext.Text = "Install >";
            else if (idx == 3) _btnNext.Text = "Finish";
        }

        private void OnNextClicked(object sender, EventArgs e)
        {
            if (_pageIndex == 0)
            {
                ShowPage(1);
            }
            else if (_pageIndex == 1)
            {
                ShowPage(2);
                StartInstallation();
            }
            else if (_pageIndex == 3)
            {
                if (_setupSucceeded && _chkLaunchAfter.Checked)
                {
                    string vaultExe = Path.Combine(_rootDir, "vault.exe");
                    if (File.Exists(vaultExe))
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = vaultExe,
                            WorkingDirectory = _rootDir,
                            UseShellExecute = true
                        });
                    }
                }
                Close();
            }
        }

        private void OnCancelClicked(object sender, EventArgs e)
        {
            if (_setupProcess != null && !_setupProcess.HasExited)
            {
                try { _setupProcess.Kill(); } catch { }
            }
            Close();
        }

        private void UpdateProgressFromLine(string line)
        {
            int nextPct = _currentPercent;
            string status = null;

            if (line.Contains("Checking Git")) { nextPct = 8; status = "Checking Git..."; }
            else if (line.Contains("Checking Python")) { nextPct = 18; status = "Checking Python 3.10+..."; }
            else if (line.Contains("Checking Node.js")) { nextPct = 28; status = "Checking Node.js & npm..."; }
            else if (line.Contains("Setting up Python virtual environment")) { nextPct = 40; status = "Creating Python virtual environment..."; }
            else if (line.Contains("Upgrading pip and installing backend dependencies")) { nextPct = 55; status = "Installing backend Python dependencies..."; }
            else if (line.Contains("Ensuring Headless Chromium")) { nextPct = 70; status = "Installing Headless Chromium for PDF export..."; }
            else if (line.Contains("Installing Frontend dependencies")) { nextPct = 80; status = "Installing frontend packages (npm ci)..."; }
            else if (line.Contains("Compiling production frontend bundle")) { nextPct = 90; status = "Building production frontend bundle..."; }
            else if (line.Contains("Generated launcher executable")) { nextPct = 95; status = "Generating Vault executables..."; }

            if (nextPct > _currentPercent)
            {
                _currentPercent = nextPct;
                double elapsedSec = (DateTime.UtcNow - _installStartUtc).TotalSeconds;
                string etaText = "";
                if (_currentPercent >= 15 && elapsedSec > 2.0)
                {
                    int remSec = (int)Math.Max(1, Math.Round(elapsedSec * (100 - _currentPercent) / _currentPercent));
                    etaText = remSec >= 60
                        ? string.Format(" (~{0}m {1}s remaining)", remSec / 60, remSec % 60)
                        : string.Format(" (~{0}s remaining)", remSec);
                }
                BeginInvoke(new Action(() =>
                {
                    _progressBar.Value = Math.Min(100, _currentPercent);
                    if (status != null) _statusLabel.Text = status;
                    _etaLabel.Text = string.Format("{0}% — {1}{2}", _currentPercent, status ?? _statusLabel.Text, etaText);
                }));
            }
        }

        private void AppendLog(string line)
        {
            if (IsDisposed) return;
            if (InvokeRequired)
            {
                BeginInvoke(new Action<string>(AppendLog), line);
                return;
            }
            _logBox.AppendText(line + Environment.NewLine);
            UpdateProgressFromLine(line);
        }

        private void StartInstallation()
        {
            _installStartUtc = DateTime.UtcNow;
            _currentPercent = 5;
            _progressBar.Value = 5;
            _etaLabel.Text = "5% — Starting installation...";

            string psScript = Path.Combine(_rootDir, @"vault-app\scripts\setup.ps1");
            if (!File.Exists(psScript))
            {
                AppendLog("[ERROR] Setup script missing: " + psScript);
                _progressBar.Style = ProgressBarStyle.Blocks;
                _statusLabel.Text = "Setup failed: setup.ps1 not found.";
                return;
            }

            Thread worker = new Thread(() =>
            {
                int exitCode = -1;
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo
                    {
                        FileName = "powershell.exe",
                        Arguments = string.Format("-NoProfile -ExecutionPolicy Bypass -File \"{0}\"", psScript),
                        WorkingDirectory = _rootDir,
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true,
                        CreateNoWindow = true
                    };
                    _setupProcess = new Process { StartInfo = psi };
                    _setupProcess.OutputDataReceived += (s, ev) => { if (ev.Data != null) AppendLog(ev.Data); };
                    _setupProcess.ErrorDataReceived += (s, ev) => { if (ev.Data != null) AppendLog(ev.Data); };
                    _setupProcess.Start();
                    _setupProcess.BeginOutputReadLine();
                    _setupProcess.BeginErrorReadLine();
                    _setupProcess.WaitForExit();
                    exitCode = _setupProcess.ExitCode;
                }
                catch (Exception ex)
                {
                    AppendLog("[ERROR] " + ex.Message);
                }

                if (exitCode == 0)
                {
                    AppendLog("[*] Creating selected shortcuts...");
                    CreateSelectedShortcuts();
                    _setupSucceeded = true;
                    BeginInvoke(new Action(() =>
                    {
                        _progressBar.Value = 100;
                        _etaLabel.Text = "100% — Installation complete!";
                        ShowPage(3);
                    }));
                }
                else
                {
                    BeginInvoke(new Action(() =>
                    {
                        _statusLabel.Text = "Installation failed (Exit Code: " + exitCode + ").";
                        _etaLabel.Text = "Failed at " + _currentPercent + "%";
                        _btnCancel.Enabled = true;
                    }));
                }
            })
            { IsBackground = true };
            worker.Start();
        }

        private void CreateSelectedShortcuts()
        {
            string vaultExe = Path.Combine(_rootDir, "vault.exe");
            string target = File.Exists(vaultExe) ? vaultExe : Path.Combine(_rootDir, @"install\windows\start.bat");
            string iconPath = Path.Combine(_rootDir, @"vault-app\assets\icons\vault.ico");

            if (_chkDesktop.Checked)
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                CreateShortcut(Path.Combine(desktop, "Vault.lnk"), target, iconPath);
            }
            if (_chkStartMenu.Checked)
            {
                string startMenu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Vault");
                Directory.CreateDirectory(startMenu);
                CreateShortcut(Path.Combine(startMenu, "Vault.lnk"), target, iconPath);
            }
            if (_chkStartup.Checked)
            {
                string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
                CreateShortcut(Path.Combine(startup, "Vault.lnk"), target, iconPath);
            }
        }

        private void CreateShortcut(string lnkPath, string targetPath, string iconPath)
        {
            try
            {
                string psCmd = string.Format(
                    "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut('{0}'); $s.TargetPath = '{1}'; $s.WorkingDirectory = '{2}'; {3} $s.Save()",
                    lnkPath.Replace("'", "''"),
                    targetPath.Replace("'", "''"),
                    _rootDir.Replace("'", "''"),
                    File.Exists(iconPath) ? string.Format("$s.IconLocation = '{0}';", iconPath.Replace("'", "''")) : ""
                );
                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = "-NoProfile -ExecutionPolicy Bypass -Command \"" + psCmd + "\"",
                    CreateNoWindow = true,
                    UseShellExecute = false
                };
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(5000);
                }
            }
            catch (Exception ex)
            {
                AppendLog("[WARN] Could not create shortcut " + lnkPath + ": " + ex.Message);
            }
        }
    }

    class SetupLauncher
    {
        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string rootDir = AppDomain.CurrentDomain.BaseDirectory;
            Application.Run(new SetupWizardForm(rootDir));
        }
    }
}
