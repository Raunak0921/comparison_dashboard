import sys
from comparison import comparison_export as _impl

sys.modules[__name__] = _impl
